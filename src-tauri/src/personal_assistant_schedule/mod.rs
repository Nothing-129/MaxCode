pub mod runner;
pub(crate) mod store;
pub(crate) mod time;

pub(crate) const SCHEDULE_CHANGED_EVENT: &str = "app://personal-assistant-schedule-changed";
pub(crate) const NOTICE_EVENT: &str = "app://personal-assistant-notice";
pub(crate) const SCHEDULE_MESSAGE_PREFIX: &str = "assistant-schedule-";
