//! 进行中的回合：把本轮已发出的事件缓存下来，页面重新打开时回放（C-09 断线重连）。
//!
//! 运行中的 CLI 不依赖某个页面：页面重载或重新挂载后，旧的 `Channel` 已经失效，
//! 但回合会继续跑完并写入数据库。这里为每个对话保存进行中回合的事件，并把最新的
//! `Channel` 作为接收端。重新打开项目时，先给出数据库里的消息，再回放本轮已发出的
//! 事件，之后继续实时推送。
//!
//! 锁的约定：先取本注册表的锁，再取数据库的锁。写入回复与发出结束事件放在同一把锁里，
//! 因此任何时刻要么“数据库里还没有回复、事件在缓存里”，要么“数据库里已有回复、缓存已移除”，
//! 同一轮内容不会既出现在数据库里又出现在缓存里（否则重新打开时会重复显示）。

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use tauri::ipc::Channel;

use super::events::DaemonEvent;

#[derive(Default)]
pub struct LiveRuns {
    runs: Mutex<HashMap<String, LiveRun>>,
}

struct LiveRun {
    /// 本轮已经发出的全部事件（按顺序），供重新打开时回放
    events: Vec<DaemonEvent>,
    /// 当前接收实时事件的页面；页面已失效时发送会失败，但事件仍记录在 `events` 中
    sink: Option<Channel<DaemonEvent>>,
}

/// 重新打开对话时的快照：数据库里的内容，以及进行中回合的事件
pub struct Attached<T> {
    pub value: T,
    pub events: Vec<DaemonEvent>,
    pub live: bool,
}

impl LiveRuns {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, LiveRun>> {
        self.runs.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// 某条对话是否有进行中的回合（用于项目/对话列表的运行状态标记）
    #[cfg(test)]
    pub fn is_running(&self, conversation_id: &str) -> bool {
        self.lock().contains_key(conversation_id)
    }

    /// 所有有进行中回合的对话 ID
    pub fn running_ids(&self) -> std::collections::HashSet<String> {
        self.lock().keys().cloned().collect()
    }

    /// 开始一轮：在同一把锁里执行 `setup`（例如写入用户消息），成功后登记这一轮，
    /// 并以 `channel` 作为接收端。同一对话已有进行中的回合时返回错误，且不执行 `setup`。
    pub fn start<T>(
        &self,
        conversation_id: &str,
        channel: Channel<DaemonEvent>,
        setup: impl FnOnce() -> Result<T, String>,
    ) -> Result<(T, Run<'_>), String> {
        let mut runs = self.lock();
        if runs.contains_key(conversation_id) {
            return Err("该项目的 agent 正在运行，请稍后再试".to_string());
        }
        let value = setup()?;
        runs.insert(
            conversation_id.to_string(),
            LiveRun { events: Vec::new(), sink: Some(channel) },
        );
        let run = Run { live: self, conversation_id: conversation_id.to_string(), finished: false };
        Ok((value, run))
    }

    /// 页面打开对话：在同一把锁里执行 `read`（读取数据库），并在有进行中的回合时
    /// 把它的接收端换成当前页面的 `channel`，返回已发出的全部事件。
    pub fn attach<T>(
        &self,
        conversation_id: &str,
        channel: Channel<DaemonEvent>,
        read: impl FnOnce() -> T,
    ) -> Attached<T> {
        let mut runs = self.lock();
        let value = read();
        match runs.get_mut(conversation_id) {
            Some(run) => {
                run.sink = Some(channel);
                Attached { value, events: run.events.clone(), live: true }
            }
            None => Attached { value, events: Vec::new(), live: false },
        }
    }
}

/// 一轮进行中的写入端。正常结束时调用 `finish`；若中途被丢弃（例如出现 panic），
/// 会移除登记，避免对话一直显示为运行中。
pub struct Run<'a> {
    live: &'a LiveRuns,
    conversation_id: String,
    finished: bool,
}

impl Run<'_> {
    /// 发出一条事件：记录到缓存，并推给当前页面（页面已失效时忽略发送失败）
    pub fn send(&self, event: DaemonEvent) {
        let mut runs = self.live.lock();
        if let Some(run) = runs.get_mut(&self.conversation_id) {
            if let Some(sink) = &run.sink {
                let _ = sink.send(event.clone());
            }
            run.events.push(event);
        }
    }

    /// 结束一轮：在同一把锁里执行 `persist`（写入回复并返回回复序号），
    /// 再用该序号构造并发出结束事件，最后移除登记。
    pub fn finish(
        mut self,
        persist: impl FnOnce() -> Option<i64>,
        tail: impl FnOnce(Option<i64>) -> Vec<DaemonEvent>,
    ) {
        let mut runs = self.live.lock();
        let reply_seq = persist();
        if let Some(run) = runs.get(&self.conversation_id) {
            if let Some(sink) = &run.sink {
                for event in tail(reply_seq) {
                    let _ = sink.send(event);
                }
            }
        }
        runs.remove(&self.conversation_id);
        self.finished = true;
    }
}

impl Drop for Run<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.live.lock().remove(&self.conversation_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    /// 计数型的接收端：每收到一条消息就加一，用来判断哪个页面收到了事件
    fn counting_channel() -> (Channel<DaemonEvent>, Arc<AtomicUsize>) {
        let count = Arc::new(AtomicUsize::new(0));
        let inner = count.clone();
        let channel = Channel::new(move |_| {
            inner.fetch_add(1, Ordering::SeqCst);
            Ok(())
        });
        (channel, count)
    }

    fn error(message: &str) -> DaemonEvent {
        DaemonEvent::Error { message: message.to_string() }
    }

    #[test]
    fn attach_replays_events_sent_so_far_and_keeps_live() {
        let live = LiveRuns::default();
        let (first, _) = counting_channel();
        let (_, run) = live.start("c1", first, || Ok(())).unwrap();
        run.send(error("a"));
        run.send(error("b"));

        // 页面重新打开：拿到已发出的两条，并接管实时接收端
        let (second, second_count) = counting_channel();
        let attached = live.attach("c1", second, || 7);
        assert!(attached.live);
        assert_eq!(attached.value, 7);
        assert_eq!(attached.events.len(), 2);

        // 之后的事件只发给新的页面
        run.send(error("c"));
        assert_eq!(second_count.load(Ordering::SeqCst), 1);
        run.finish(|| None, |_| vec![error("end")]);
        assert_eq!(second_count.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn attach_without_running_turn_is_not_live() {
        let live = LiveRuns::default();
        let (channel, count) = counting_channel();
        let attached = live.attach("c1", channel, || "db");
        assert!(!attached.live);
        assert!(attached.events.is_empty());
        assert_eq!(attached.value, "db");
        assert_eq!(count.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn finished_turn_is_no_longer_live_and_persist_runs_under_the_lock() {
        let live = LiveRuns::default();
        let (channel, _) = counting_channel();
        let (_, run) = live.start("c1", channel, || Ok(())).unwrap();
        let mut persisted = false;
        run.finish(
            || {
                persisted = true;
                None
            },
            |_| vec![error("end")],
        );
        assert!(persisted);

        let (other, _) = counting_channel();
        let attached = live.attach("c1", other, || ());
        assert!(!attached.live);
        assert!(attached.events.is_empty());
    }

    #[test]
    fn second_start_is_refused_without_running_setup() {
        let live = LiveRuns::default();
        let (first, _) = counting_channel();
        let (_, _run) = live.start("c1", first, || Ok(())).unwrap();

        let (second, _) = counting_channel();
        let mut setup_ran = false;
        let result = live.start("c1", second, || {
            setup_ran = true;
            Ok(())
        });
        assert!(result.is_err());
        assert!(!setup_ran);
    }

    #[test]
    fn failed_setup_registers_nothing() {
        let live = LiveRuns::default();
        let (channel, _) = counting_channel();
        let result: Result<((), Run<'_>), String> =
            live.start("c1", channel, || Err("没有可以重试的失败回合".to_string()));
        assert!(result.is_err());
        let (other, _) = counting_channel();
        assert!(!live.attach("c1", other, || ()).live);
    }

    #[test]
    fn dropped_run_is_removed() {
        let live = LiveRuns::default();
        let (channel, _) = counting_channel();
        {
            let (_, _run) = live.start("c1", channel, || Ok(())).unwrap();
        }
        let (other, _) = counting_channel();
        assert!(!live.attach("c1", other, || ()).live);
    }

    #[test]
    fn running_ids_track_active_turns_per_project() {
        let live = LiveRuns::default();
        let (a, _) = counting_channel();
        let (b, _) = counting_channel();
        let (_, run_a) = live.start("p1", a, || Ok(())).unwrap();
        let (_, run_b) = live.start("p2", b, || Ok(())).unwrap();
        assert!(live.is_running("p1"));
        assert!(live.running_ids().contains("p1"));
        assert!(live.running_ids().contains("p2"));

        run_a.finish(|| None, |_| vec![]);
        assert!(!live.is_running("p1"));
        assert!(!live.running_ids().contains("p1"));
        assert!(live.is_running("p2"));

        drop(run_b);
        assert!(live.running_ids().is_empty());
    }
}
