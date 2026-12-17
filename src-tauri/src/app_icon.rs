//! 应用启动时应用自定义图标。
//!
//! - 所有平台：设置主窗口图标（Windows / Linux 的标题栏与任务栏生效）。
//! - macOS：设置 Dock 图标。开发模式下可执行文件没有打包进 .app，
//!   Dock 默认显示通用图标，因此需要在运行时替换。

use tauri::{App, Manager, image::Image};

/// 与 `tauri.conf.json` 中 `bundle.icon` 使用的是同一张源图。
const ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

pub fn apply(app: &App) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.set_icon(Image::from_bytes(ICON_PNG)?)?;
    }

    #[cfg(target_os = "macos")]
    macos::set_dock_icon(ICON_PNG);

    Ok(())
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    pub fn set_dock_icon(png: &[u8]) {
        // setup 回调运行在主线程；若不在主线程则直接跳过，避免 panic。
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };

        let data = NSData::with_bytes(png);
        let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
            return;
        };

        let app = NSApplication::sharedApplication(mtm);
        unsafe { app.setApplicationIconImage(Some(&image)) };
    }
}
