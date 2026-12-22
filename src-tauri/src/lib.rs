// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod app_icon;
mod daemon;
mod linked_dirs;
mod projects;
mod storage;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(daemon::RunningSessions::default())
        .manage(daemon::LiveRuns::default())
        .setup(|app| {
            storage::init(app)?;
            app_icon::apply(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            daemon::health,
            daemon::chat,
            daemon::agent_catalog,
            daemon::open_chat,
            daemon::stop_chat,
            daemon::attachments::import_attachment_paths,
            daemon::attachments::import_attachment_bytes,
            daemon::attachments::attachment_workspace_dir,
            daemon::prototype::prototype_artifact,
            daemon::prototype::prototype_source,
            daemon::prototype::prototype_lint,
            daemon::file_versions::prototype_versions,
            daemon::file_versions::prototype_version,
            daemon::file_versions::prototype_version_restore,
            projects::list_projects,
            projects::create_project,
            projects::validate_linked_dirs,
            projects::update_project,
            projects::duplicate_project,
            projects::delete_project,
            projects::list_recent_linked_dirs,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
