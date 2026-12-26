//! The language of what the person reads. Every text stands in both where it is used, English first.
use std::sync::atomic::{AtomicBool, Ordering};

static THAI: AtomicBool = AtomicBool::new(false);
pub fn thai() -> bool { THAI.load(Ordering::Relaxed) }
pub fn set(thai: bool) { THAI.store(thai, Ordering::Relaxed); }
/// The one saved in the settings, for what is said before they are read. What a CLI is told on its way up is read along with it.
pub fn load() {
    let kept: Option<crate::types::Settings> = std::fs::read_to_string(crate::paths::at("bridge.yaml")).ok().and_then(|t| serde_yaml_ng::from_str(&t).ok());
    let s = kept.unwrap_or_default();
    set(s.thai);
    crate::context::set(s.context);
}
pub fn tr<T>(en: T, th: T) -> T { if thai() { th } else { en } }

/// `format!` in the chosen language. Both take the same arguments.
#[macro_export]
macro_rules! say {
    ($en:literal, $th:literal $(, $($arg:tt)*)?) => { if $crate::lang::thai() { format!($th $(, $($arg)*)?) } else { format!($en $(, $($arg)*)?) } };
}
