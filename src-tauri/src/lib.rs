// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod app_icon;
mod auth;
mod daemon;
mod design_systems;
mod linked_dirs;
mod projects;
mod runtime_logs;
mod storage;
mod webview_capture;
mod workspace;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(daemon::RunningSessions::default())
        .manage(daemon::LiveRuns::default())
        .manage(daemon::share::ShareState::default())
        .setup(|app| {
            storage::init(app)?;
            runtime_logs::init(app)?;
            daemon::browser_sessions::init(app)?;
            app_icon::apply(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            auth::auth_status,
            auth::auth_start_login,
            auth::auth_poll_login,
            auth::auth_logout,
            workspace::workspace_directory,
            workspace::workspace_context,
            workspace::workspace_set_active,
            webview_capture::capture_webview,
            daemon::health,
            runtime_logs::log_frontend,
            runtime_logs::list_runtime_logs,
            runtime_logs::clear_runtime_logs,
            daemon::chat,
            daemon::steer_chat,
            daemon::record_failed_send,
            daemon::set_message_feedback,
            daemon::agent_catalog,
            daemon::agent_test::test_agent,
            daemon::detect_agents,
            daemon::open_chat,
            daemon::stop_chat,
            daemon::attachments::import_attachment_paths,
            daemon::attachments::import_attachment_bytes,
            daemon::attachments::delete_attachment,
            daemon::attachments::attachment_workspace_dir,
            daemon::attachments::attachment_path_directories,
            daemon::comments::list_preview_comments,
            daemon::comments::save_preview_comment,
            daemon::comments::sync_preview_comment_author,
            daemon::comments::delete_preview_comment,
            daemon::comments::set_preview_comment_status,
            daemon::prototype::prototype_project,
            daemon::prototype::prototype_source,
            daemon::prototype::prototype_lint,
            daemon::prototype::prototype_file_create,
            daemon::prototype::prototype_file_rename,
            daemon::prototype::prototype_file_delete,
            daemon::prototype::prototype_file_upload,
            daemon::export::prototype_export_manifest,
            daemon::export::export_project_zip,
            daemon::export::export_project_html,
            daemon::share::public_share_state,
            daemon::share::public_share_freshness,
            daemon::share::public_share_publish,
            daemon::share::public_share_stop,
            daemon::file_versions::prototype_versions,
            daemon::file_versions::prototype_version,
            daemon::file_versions::prototype_version_restore,
            daemon::file_versions::prototype_file_write,
            projects::list_projects,
            projects::create_project,
            projects::validate_linked_dirs,
            projects::validate_linked_contexts,
            projects::list_reference_projects,
            projects::update_project,
            projects::duplicate_project,
            projects::delete_project,
            projects::set_project_visibility,
            projects::list_recent_linked_dirs,
            design_systems::list_design_systems,
            design_systems::get_design_system,
            design_systems::collect_local_design_evidence,
            design_systems::create_design_system,
            design_systems::update_design_system,
            design_systems::delete_design_system,
            design_systems::audit_design_system,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            use tauri::Manager;
            if let Some(service) = app_handle.try_state::<daemon::browser_sessions::BrowserSessionService>() {
                service.shutdown_active();
            }
        }
    });
}
