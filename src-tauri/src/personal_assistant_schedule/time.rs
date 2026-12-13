//! Time calculations shared by assistant routines and reminders.
//!
//! Adapted from MaxCode v0.51.1 (f00a427aa), `personal_agent/routines.rs`
//! and `personal_agent/due.rs` (Apache-2.0).

use chrono::{
    DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc, Weekday,
};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

use crate::db::service::automation_service::compute_next_run;

const MAX_LATE_SECS: i64 = 2 * 3600;
pub(super) const FAILURES_TO_PAUSE: i32 = 3;
pub(super) const PAST_GRACE_SECS: i64 = 60;
pub(super) const LATE_AFTER_SECS: i64 = 120;

/// The schedule's next time after `after`.
pub fn next_run(cron: &str, tz: Tz, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
    compute_next_run(cron, tz.name(), after).ok().flatten()
}

/// How late a scheduled time may be and still run: half the gap to the
/// next, at most [`MAX_LATE_SECS`].
pub fn grace(cron: &str, tz: Tz, at: DateTime<Utc>) -> Duration {
    let cap = Duration::seconds(MAX_LATE_SECS);
    match next_run(cron, tz, at) {
        Some(n) => ((n - at) / 2).min(cap),
        None => cap,
    }
}

/// What a scheduled routine due at `due` does when it is looked at `now`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DueNow {
    /// Run for its time `at`; `missed` earlier times went by unrun.
    Run {
        at: DateTime<Utc>,
        missed: u32,
        next: Option<DateTime<Utc>>,
    },
    /// Every time up to now went by too long ago: `times` of them, the
    /// latest `at`.
    Missed {
        at: DateTime<Utc>,
        times: u32,
        next: Option<DateTime<Utc>>,
    },
}

pub fn due_now(cron: &str, tz: Tz, due: DateTime<Utc>, now: DateTime<Utc>) -> DueNow {
    let mut last = due;
    let mut before = 0u32;
    for _ in 0..10_000 {
        match next_run(cron, tz, last) {
            Some(n) if n <= now => {
                before += 1;
                last = n;
            }
            _ => break,
        }
    }
    let next = next_run(cron, tz, now);
    if now - last <= grace(cron, tz, last) {
        DueNow::Run {
            at: last,
            missed: before,
            next,
        }
    } else {
        DueNow::Missed {
            at: last,
            times: before + 1,
            next,
        }
    }
}

/// How a matter repeats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Every {
    Daily,
    /// Monday to Friday.
    Weekdays,
    /// On the given days of the week.
    Weekly,
    /// On the given day of the month; past a short month's end, its last.
    Monthly,
}

impl Every {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekdays => "weekdays",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
        }
    }

    pub(super) fn from_str(value: &str) -> Option<Self> {
        match value {
            "daily" => Some(Self::Daily),
            "weekdays" => Some(Self::Weekdays),
            "weekly" => Some(Self::Weekly),
            "monthly" => Some(Self::Monthly),
            _ => None,
        }
    }
}

/// A day of the week, as the rules write it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Day {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
    Sat,
    Sun,
}

impl Day {
    fn weekday(self) -> Weekday {
        match self {
            Day::Mon => Weekday::Mon,
            Day::Tue => Weekday::Tue,
            Day::Wed => Weekday::Wed,
            Day::Thu => Weekday::Thu,
            Day::Fri => Weekday::Fri,
            Day::Sat => Weekday::Sat,
            Day::Sun => Weekday::Sun,
        }
    }

    fn of(w: Weekday) -> Self {
        match w {
            Weekday::Mon => Day::Mon,
            Weekday::Tue => Day::Tue,
            Weekday::Wed => Day::Wed,
            Weekday::Thu => Day::Thu,
            Weekday::Fri => Day::Fri,
            Weekday::Sat => Day::Sat,
            Weekday::Sun => Day::Sun,
        }
    }
}

/// A matter's repeat rule (`personal_agent_item.repeat`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repeat {
    pub every: Every,
    /// `weekly`: the days.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub days: Vec<Day>,
    /// `monthly`: the day of the month, 1–31.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub day: Option<u32>,
    /// The owner's wall-clock time, `HH:MM`.
    pub at: String,
    /// The last day it may fall on, in the owner's zone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<NaiveDate>,
    /// The zone its next time was set in (1.12): when the owner's zone is
    /// another, the clock moves that time to `at` in theirs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<String>,
    /// Its next time is a moment of its own — the owner put it off, or the
    /// assistant moved it — not the rule's: a change of zone leaves it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub moment: bool,
}

impl Repeat {
    /// The reminder editor uses the first occurrence to set the wall-clock rule.
    pub(super) fn from_first(every: Every, first: DateTime<Utc>, tz: Tz) -> Self {
        let first = first.with_timezone(&tz);
        Self {
            every,
            days: if every == Every::Weekly {
                vec![Day::of(first.weekday())]
            } else {
                Vec::new()
            },
            day: (every == Every::Monthly).then(|| first.day()),
            at: first.format("%H:%M").to_string(),
            until: None,
            zone: None,
            moment: false,
        }
    }
    /// Its wall-clock time.
    pub fn time(&self) -> NaiveTime {
        NaiveTime::parse_from_str(&self.at, "%H:%M").unwrap_or(NaiveTime::MIN)
    }

    fn falls_on(&self, date: NaiveDate) -> bool {
        match self.every {
            Every::Daily => true,
            Every::Weekdays => !matches!(date.weekday(), Weekday::Sat | Weekday::Sun),
            Every::Weekly => self.days.iter().any(|d| d.weekday() == date.weekday()),
            Every::Monthly => {
                let want = self.day.unwrap_or(1).clamp(1, 31);
                date.day() == want.min(days_in_month(date))
            }
        }
    }
}

fn days_in_month(date: NaiveDate) -> u32 {
    let (y, m) = (date.year(), date.month());
    let first_next = if m == 12 {
        NaiveDate::from_ymd_opt(y + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(y, m + 1, 1)
    };
    first_next
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

/// The instant of a wall-clock time in `tz`: a time skipped by a change to
/// summer time moves to the first that exists; one that happens twice is
/// the first.
pub fn local_at(tz: Tz, local: NaiveDateTime) -> DateTime<Utc> {
    let mut t = local;
    for _ in 0..=180 {
        match tz.from_local_datetime(&t) {
            chrono::LocalResult::Single(x) => return x.with_timezone(&Utc),
            chrono::LocalResult::Ambiguous(a, _) => return a.with_timezone(&Utc),
            chrono::LocalResult::None => t += Duration::minutes(1),
        }
    }
    // No zone skips three hours; read it as UTC rather than fail.
    Utc.from_utc_datetime(&local)
}

/// The rule's first time after `t`, or `None` once it has ended.
pub fn next_after(rule: &Repeat, tz: Tz, t: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let at = rule.time();
    let mut date = t.with_timezone(&tz).date_naive().pred_opt()?;
    for _ in 0..400 {
        if rule.until.is_some_and(|u| date > u) {
            return None;
        }
        if rule.falls_on(date) {
            let occ = local_at(tz, date.and_time(at));
            if occ > t {
                return Some(occ);
            }
        }
        date = date.succ_opt()?;
    }
    None
}

/// The occurrence that fires when a matter due at `from` is looked at
/// `now`: for a repeating one, the latest of its times by then — those
/// before it were missed and are not sent again — and how many those were.
pub fn catch_up(
    rule: Option<&Repeat>,
    tz: Tz,
    from: DateTime<Utc>,
    now: DateTime<Utc>,
) -> (DateTime<Utc>, u32) {
    let mut occ = from;
    let mut missed = 0;
    if let Some(rule) = rule {
        for _ in 0..5_000 {
            match next_after(rule, tz, occ) {
                Some(n) if n <= now => {
                    occ = n;
                    missed += 1;
                }
                _ => break,
            }
        }
    }
    (occ, missed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn instant(value: &str) -> DateTime<Utc> {
        value.parse().unwrap()
    }

    #[test]
    fn routine_runs_only_latest_occurrence_inside_the_upstream_grace() {
        let due = instant("2026-12-10T08:00:00Z");
        let latest = instant("2026-12-10T08:40:00Z");
        let next = Some(instant("2026-12-10T09:00:00Z"));
        let zone = chrono_tz::Asia::Shanghai;
        let cron = "*/20 * * * *";
        assert_eq!(
            due_now(cron, zone, due, instant("2026-12-10T08:50:00Z")),
            DueNow::Run {
                at: latest,
                missed: 2,
                next
            },
        );
        assert_eq!(
            due_now(cron, zone, due, instant("2026-12-10T08:50:01Z")),
            DueNow::Missed {
                at: latest,
                times: 3,
                next
            },
        );
    }

    #[test]
    fn repeat_keeps_local_time_across_dst_and_the_last_day_of_short_months() {
        let new_york = chrono_tz::America::New_York;
        let before = instant("2026-03-07T07:30:00Z");
        let daily = Repeat::from_first(Every::Daily, before, new_york);
        assert_eq!(
            next_after(&daily, new_york, before),
            Some(instant("2026-03-08T07:00:00Z"))
        );
        assert_eq!(
            next_after(&daily, new_york, instant("2026-03-08T07:00:00Z")),
            Some(instant("2026-03-09T06:30:00Z"))
        );
        let utc = chrono_tz::UTC;
        let january = instant("2026-01-31T08:00:00Z");
        let monthly = Repeat::from_first(Every::Monthly, january, utc);
        assert_eq!(
            next_after(&monthly, utc, january),
            Some(instant("2026-02-28T08:00:00Z"))
        );
    }
}
