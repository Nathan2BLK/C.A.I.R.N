//! The app's lines in Cairn's diagnostic journal (~/.cairn/logs/app-YYYY-MM-DD.jsonl), in the format of
//! core/log/events.mjs: event codes from its catalogue (core/log/catalog.mjs, the `app.*` events), numbers,
//! booleans and codes only. Never a message, a path or anything a person typed. The Node side checks every
//! line again when it reads them, prunes the folder (14 days, 20 MB) and puts them in the support report.
//! Writing never fails the app.

use serde_json::{Map, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// A file stops growing at this size (the Node side starts a new one; the app only writes a few lines a day).
const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;

/// The events the app may write, and the fields of each (the same names as the catalogue).
const EVENTS: &[(&str, &[&str])] = &[
    ("app.start", &["ms"]),
    ("app.hub.fail", &["error"]),
    ("app.update", &["ok", "to", "error"]),
    ("app.export", &["ok", "error"]),
    ("app.open", &["what", "ok", "error"]),
];

fn logs_dir(home: &Path) -> PathBuf {
    home.join("logs")
}

/// Off when CAIRN_LOG is off/0, or when the person turned the journal off (logs/config.json enabled: false).
fn enabled(home: &Path) -> bool {
    if let Ok(flag) = std::env::var("CAIRN_LOG") {
        let flag = flag.to_ascii_lowercase();
        if flag == "off" || flag == "0" {
            return false;
        }
    }
    let Ok(text) = fs::read_to_string(logs_dir(home).join("config.json")) else {
        return true;
    };
    let text = text.trim_start_matches('\u{feff}');
    match serde_json::from_str::<Value>(text) {
        Ok(value) => value.get("enabled") != Some(&Value::Bool(false)),
        Err(_) => true,
    }
}

/// A code: letters, digits and `_ . : -`, at most 48 characters (core/log/events.mjs `code`).
pub fn is_code(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 48
        && text
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
}

/// Keeps the declared fields whose value is a number, a boolean or a code; drops the rest.
fn clean(ev: &str, fields: Map<String, Value>) -> Option<Map<String, Value>> {
    let allowed = EVENTS.iter().find(|(name, _)| *name == ev)?.1;
    let mut out = Map::new();
    for (key, value) in fields {
        if !allowed.contains(&key.as_str()) {
            continue;
        }
        let keep = match &value {
            Value::Bool(_) => true,
            Value::Number(n) => n.is_u64() || n.is_i64(),
            Value::String(s) => is_code(s),
            _ => false,
        };
        if keep {
            out.insert(key, value);
        }
    }
    Some(out)
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian (Howard Hinnant's civil_from_days).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// (day "YYYY-MM-DD", time "YYYY-MM-DDTHH:MM:SS.mmmZ") for a moment.
pub fn stamp(at: SystemTime) -> (String, String) {
    let since = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = since.as_secs() as i64;
    let (y, m, d) = civil(secs.div_euclid(86_400));
    let rest = secs.rem_euclid(86_400);
    let day = format!("{y:04}-{m:02}-{d:02}");
    let time = format!(
        "{day}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3600,
        (rest % 3600) / 60,
        rest % 60,
        since.subsec_millis()
    );
    (day, time)
}

/// Writes one line; returns it (for tests), or None when the journal is off or the write failed.
pub fn event_in(
    home: &Path,
    ev: &str,
    level: &str,
    fields: Value,
    at: SystemTime,
) -> Option<String> {
    if !enabled(home) {
        return None;
    }
    let Value::Object(fields) = fields else {
        return None;
    };
    let fields = clean(ev, fields)?;
    let level = if matches!(level, "error" | "warn" | "info" | "debug") {
        level
    } else {
        "info"
    };
    let (day, time) = stamp(at);
    let mut line = Map::new();
    line.insert("t".into(), Value::String(time));
    line.insert("lvl".into(), Value::String(level.into()));
    line.insert("ev".into(), Value::String(ev.into()));
    line.insert("v".into(), Value::String(env!("CARGO_PKG_VERSION").into()));
    line.extend(fields);
    let text = Value::Object(line).to_string();
    let dir = logs_dir(home);
    fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("app-{day}.jsonl"));
    if fs::metadata(&path).map(|m| m.len()).unwrap_or(0) >= MAX_FILE_BYTES {
        return None;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .ok()?;
    file.write_all(format!("{text}\n").as_bytes()).ok()?;
    Some(text)
}

/// One line in this person's journal (~/.cairn, or CAIRN_HOME).
pub fn event(ev: &str, level: &str, fields: Value) {
    let _ = event_in(
        &crate::cairn::cairn_home(),
        ev,
        level,
        fields,
        SystemTime::now(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cairn-journal-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn dates_are_utc_calendar_days() {
        assert_eq!(stamp(UNIX_EPOCH).0, "1970-01-01");
        let at = UNIX_EPOCH + Duration::from_millis(1_797_422_400_123); // 2026-12-16T12:00:00.123Z
        assert_eq!(
            stamp(at),
            ("2026-12-16".into(), "2026-12-16T12:00:00.123Z".into())
        );
        let leap = UNIX_EPOCH + Duration::from_secs(1_709_164_800); // 2024-02-29
        assert_eq!(stamp(leap).0, "2024-02-29");
    }

    #[test]
    fn only_declared_fields_with_plain_values_are_written() {
        let home = temp("fields");
        let at = UNIX_EPOCH + Duration::from_secs(1_797_422_400);
        let line = event_in(
            &home,
            "app.hub.fail",
            "error",
            json!({ "error": "start-timeout", "message": "C:\\Users\\nate\\secret", "ms": 3 }),
            at,
        )
        .expect("written");
        assert!(line.contains("\"error\":\"start-timeout\""));
        assert!(!line.contains("nate") && !line.contains("message") && !line.contains("\"ms\""));
        let bad = event_in(
            &home,
            "app.hub.fail",
            "error",
            json!({ "error": "has spaces / and a path" }),
            at,
        )
        .unwrap();
        assert!(!bad.contains("has spaces"));
        assert!(event_in(&home, "app.unknown", "info", json!({}), at).is_none());
        let written = fs::read_to_string(home.join("logs").join("app-2026-12-16.jsonl")).unwrap();
        assert_eq!(written.lines().count(), 2);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn the_journal_can_be_turned_off() {
        let home = temp("off");
        fs::create_dir_all(home.join("logs")).unwrap();
        fs::write(
            home.join("logs").join("config.json"),
            "{\"enabled\": false}",
        )
        .unwrap();
        assert!(event_in(
            &home,
            "app.start",
            "info",
            json!({ "ms": 5 }),
            SystemTime::now()
        )
        .is_none());
        fs::write(home.join("logs").join("config.json"), "{ broken").unwrap();
        assert!(event_in(
            &home,
            "app.start",
            "info",
            json!({ "ms": 5 }),
            SystemTime::now()
        )
        .is_some());
        let _ = fs::remove_dir_all(&home);
    }
}
