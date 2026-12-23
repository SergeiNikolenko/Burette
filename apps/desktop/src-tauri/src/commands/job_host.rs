//! Host-side helpers for long-running jobs: keeping the computer awake while
//! any window runs a job, and posting a notification when one finishes.

use std::collections::{BTreeMap, BTreeSet};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use tauri::{Manager, Runtime, WebviewWindow};

struct SleepPrevention {
    active_windows: BTreeSet<String>,
    window_generations: BTreeMap<String, u64>,
    caffeinate: Option<Child>,
}

static SLEEP_PREVENTION: Mutex<SleepPrevention> = Mutex::new(SleepPrevention {
    active_windows: BTreeSet::new(),
    window_generations: BTreeMap::new(),
    caffeinate: None,
});

static SLEEP_PREVENTION_SEQ: AtomicU64 = AtomicU64::new(1);

/// Records whether the calling window has running jobs that should keep the
/// system awake. A `caffeinate -i -w <pid>` child (a `systemd-inhibit` child on
/// Linux, a hidden PowerShell child on Windows) holds the idle-sleep assertion
/// while any window asks for it, and exits with the app.
#[tauri::command]
pub(crate) async fn set_sleep_prevention<R: Runtime>(
    window: WebviewWindow<R>,
    active: bool,
) -> Result<(), String> {
    let label = window.label().to_string();
    let app = window.app_handle().clone();
    let seq = SLEEP_PREVENTION_SEQ.fetch_add(1, Ordering::AcqRel);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = SLEEP_PREVENTION
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if active && app.get_webview_window(&label).is_none() {
            return Ok(());
        }
        state.set_window_active(&label, active, seq)
    })
    .await
    .map_err(|err| err.to_string())?
}

pub(crate) fn window_destroyed(label: &str) {
    let seq = SLEEP_PREVENTION_SEQ.fetch_add(1, Ordering::AcqRel);
    let _ = SLEEP_PREVENTION
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .set_window_active(label, false, seq);
}

impl SleepPrevention {
    fn set_window_active(&mut self, label: &str, active: bool, seq: u64) -> Result<(), String> {
        if self
            .window_generations
            .get(label)
            .is_some_and(|&latest| seq < latest)
        {
            return Ok(());
        }
        self.window_generations.insert(label.to_string(), seq);
        if active {
            self.active_windows.insert(label.to_string());
        } else {
            self.active_windows.remove(label);
        }
        if self.active_windows.is_empty() {
            if let Some(mut child) = self.caffeinate.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Ok(());
        }
        let running = self
            .caffeinate
            .as_mut()
            .is_some_and(|child| matches!(child.try_wait(), Ok(None)));
        if !running {
            self.caffeinate = Some(spawn_caffeinate()?);
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn spawn_caffeinate() -> Result<Child, String> {
    Command::new("/usr/bin/caffeinate")
        .args(["-i", "-w", &std::process::id().to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Cannot keep the Mac awake: {error}"))
}

/// logind holds the inhibitor lock until `tail --pid` returns, which it does
/// when the app exits.
#[cfg(target_os = "linux")]
fn spawn_caffeinate() -> Result<Child, String> {
    Command::new("systemd-inhibit")
        .args([
            "--what=idle:sleep",
            "--who=Burette",
            "--why=Running molecular jobs",
            "--mode=block",
            "tail",
            "-f",
            "/dev/null",
            &format!("--pid={}", std::process::id()),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Cannot keep the computer awake: {error}"))
}

/// `SetThreadExecutionState` holds only while the calling thread lives, so the
/// assertion is owned by a PowerShell child that waits for the app to exit.
#[cfg(windows)]
fn spawn_caffeinate() -> Result<Child, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
    let script = format!(
        "$k = Add-Type -Name Power -Namespace Burette -PassThru -MemberDefinition \
         '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'; \
         [void]$k::SetThreadExecutionState([uint32]2147483649); Wait-Process -Id {}",
        std::process::id()
    );
    Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Cannot keep the computer awake: {error}"))
}

#[tauri::command]
pub(crate) fn notify_job_finished<R: Runtime>(
    app: tauri::AppHandle<R>,
    title: String,
    body: String,
) -> Result<(), String> {
    let title = bounded(&title, 120);
    let body = bounded(&body, 400);
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        // SAFETY: Objective-C calls on classes from linked system frameworks;
        // every object created here is released before returning.
        if unsafe { macos::post_user_notification(&title, &body) } {
            return Ok(());
        }
        post_with_osascript(&title, &body)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut notification = notify_rust::Notification::new();
        // Windows attributes a toast to the Start menu shortcut carrying this
        // AppUserModelID, which the installer sets to the bundle identifier.
        #[cfg(windows)]
        notification.app_id(&app.config().identifier);
        #[cfg(target_os = "linux")]
        let _ = app;
        notification
            .appname("Burette")
            .summary(&title)
            .body(&body)
            .show()
            .map(|_| ())
            .map_err(|error| format!("Cannot post a notification: {error}"))
    }
}

fn bounded(value: &str, limit: usize) -> String {
    value.trim().chars().take(limit).collect()
}

/// Fallback for unbundled development builds, where the notification center
/// has no application identity to post under.
#[cfg(target_os = "macos")]
fn post_with_osascript(title: &str, body: &str) -> Result<(), String> {
    Command::new("/usr/bin/osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv)",
            "-e",
            "end run",
            title,
            body,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Cannot post a notification: {error}"))
}

#[cfg(target_os = "macos")]
mod macos {
    use block::ConcreteBlock;
    use cocoa::base::{id, nil, BOOL, NO};
    use cocoa::foundation::NSString;
    use objc::runtime::Class;
    use objc::{class, msg_send, sel, sel_impl};

    #[link(name = "UserNotifications", kind = "framework")]
    extern "C" {}

    const AUTHORIZATION_SOUND: usize = 1 << 1;
    const AUTHORIZATION_ALERT: usize = 1 << 2;

    /// Posts through UNUserNotificationCenter. Returns `false` when the process
    /// is not a bundled app, since the center raises without a bundle identity.
    pub(super) unsafe fn post_user_notification(title: &str, body: &str) -> bool {
        let bundle: id = msg_send![class!(NSBundle), mainBundle];
        let identifier: id = msg_send![bundle, bundleIdentifier];
        if identifier == nil {
            return false;
        }
        let bundle_path: id = msg_send![bundle, bundlePath];
        let suffix = NSString::alloc(nil).init_str(".app");
        let bundled: BOOL = msg_send![bundle_path, hasSuffix: suffix];
        let _: () = msg_send![suffix, release];
        if bundled == NO {
            return false;
        }
        let (Some(center_class), Some(content_class), Some(request_class)) = (
            Class::get("UNUserNotificationCenter"),
            Class::get("UNMutableNotificationContent"),
            Class::get("UNNotificationRequest"),
        ) else {
            return false;
        };
        let center: id = msg_send![center_class, currentNotificationCenter];
        if center == nil {
            return false;
        }
        let authorization = ConcreteBlock::new(|_granted: BOOL, _error: id| {}).copy();
        let _: () = msg_send![
            center,
            requestAuthorizationWithOptions: AUTHORIZATION_ALERT | AUTHORIZATION_SOUND
            completionHandler: &*authorization
        ];

        let content: id = msg_send![content_class, new];
        let title = NSString::alloc(nil).init_str(title);
        let body = NSString::alloc(nil).init_str(body);
        let request_id = NSString::alloc(nil).init_str(&uuid::Uuid::new_v4().to_string());
        let _: () = msg_send![content, setTitle: title];
        let _: () = msg_send![content, setBody: body];
        let request: id = msg_send![
            request_class,
            requestWithIdentifier: request_id
            content: content
            trigger: nil
        ];
        let posted = request != nil;
        if posted {
            let _: () =
                msg_send![center, addNotificationRequest: request withCompletionHandler: nil];
        }
        for object in [content, title, body, request_id] {
            let _: () = msg_send![object, release];
        }
        posted
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn closing_windows_releases_sleep_assertion_after_last_requester() {
        let mut state = SleepPrevention {
            active_windows: BTreeSet::new(),
            window_generations: BTreeMap::new(),
            caffeinate: None,
        };
        state.set_window_active("first", true, 1).unwrap();
        state.set_window_active("second", true, 2).unwrap();
        let pid = state.caffeinate.as_ref().unwrap().id();
        state.set_window_active("first", false, 3).unwrap();
        assert_eq!(state.active_windows, BTreeSet::from(["second".to_string()]));
        assert_eq!(state.caffeinate.as_ref().unwrap().id(), pid);
        assert!(state
            .caffeinate
            .as_mut()
            .unwrap()
            .try_wait()
            .unwrap()
            .is_none());
        state.set_window_active("second", false, 4).unwrap();
        assert!(state.active_windows.is_empty());
        assert!(state.caffeinate.is_none());
        // Stale active=true arriving out of order must not re-enable sleep prevention.
        state.set_window_active("second", true, 2).unwrap();
        assert!(state.active_windows.is_empty());
        assert!(state.caffeinate.is_none());
        state.set_window_active("second", false, 5).unwrap();
        assert!(state.caffeinate.is_none());
    }
}
