//! What the tray shows besides the inbox: the credit balance and the jobs
//! that are running, plus a toast when a job finishes. And the quick bar's
//! platform switch. Three [`PollTarget`]s of the one poller (`poller.rs`):
//!
//! - [`CreditsTarget`] (`features.credits`): `GET /api/v1/me/` every minute,
//!   the balance as a tooltip line and a menu line („Guthaben: 12 Credits“),
//!   and one toast each time the server reports it `low` (below the
//!   operator's threshold; absent reads as not low).
//! - [`RunsTarget`] (`features.desktop_enabled`, so always while signed in):
//!   the first page of `GET /api/v1/runs/`, every [`IDLE_INTERVAL`] and every
//!   [`MIN_INTERVAL`] while something runs. The count goes to the tray („2
//!   Aufträge laufen“, which opens Verlauf). A tool run seen running and
//!   then finished toasts („Fertig: Zusammenfassen“), unless one of the
//!   app's windows has the focus. Chat and assistant turns are counted but
//!   never toast: their answer shows where they were asked.
//! - [`QuickBarTarget`] (`features.quick_bar`): asks nothing; the switch alone
//!   registers or drops the quick bar's shortcut (`quick_bar.rs`).
//! - [`ComputerUseTarget`] (`features.computer_use`): asks nothing; the switch
//!   alone registers or drops Nibdive's shortcut
//!   (`screen_agent/pill.rs`).
//! - [`NibPetTarget`] (`features.nib`): the switch lets Nib's desktop
//!   window show (`nib_pet.rs`); while the person has that window on, it
//!   also reads Nib's profile (`GET /api/v1/assistants/nib/`) for the
//!   equipped skin, every [`CONFIG_TTL`].
//!
//! `Run` and `Me` mirror the contract's schemas (only the fields read);
//! re-check them when `npm run contract:sync` changes those schemas.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde::Deserialize;

use crate::notify::Toast;
use crate::poller::{
    json_reply, BoxFuture, Ctx, Outcome, PollError, PollTarget, Sink, CONFIG_TTL, MIN_INTERVAL,
};

/// How often the runs are read while nothing runs.
pub const IDLE_INTERVAL: Duration = Duration::from_secs(30);
/// How often the balance is read.
pub const CREDITS_INTERVAL: Duration = Duration::from_secs(60);
/// The newest runs looked at; older ones are not „running“ any more in practice.
const RUNS_PATH: &str = "api/v1/runs/?limit=20";
/// `RunStatus` values that end a run; any other (open set) counts as running.
const FINISHED: [&str; 3] = ["succeeded", "failed", "canceled"];

// ---------------------------------------------------------------------------
// Credits.

/// The balance as the person reads it, by the web app's rule: rounded down,
/// whole credits from 10 on, two decimals below: `"90663.35"` → „90.663“,
/// `"3.50"` → „3,50“ (German) or „3.50“ (English). A value that is no number
/// is shown as sent.
pub fn format_balance(decimal: &str, english: bool) -> String {
    let Some(value) = decimal.parse::<f64>().ok().filter(|value| value.is_finite()) else {
        return decimal.to_owned();
    };
    let shown = if value.abs() >= 10.0 {
        value.floor()
    } else {
        // Rounded to a millionth first: 0.29 * 100 is 28.999999999999996.
        ((value * 1e8).round() / 1e6).floor() / 100.0
    };
    let text = if shown.fract() == 0.0 { format!("{shown:.0}") } else { format!("{shown:.2}") };
    let (whole, decimals) = text.split_once('.').unwrap_or((&text, ""));
    let (sign, digits) = whole.strip_prefix('-').map_or(("", whole), |digits| ("-", digits));
    let (group, point) = if english { (',', '.') } else { ('.', ',') };
    let mut out = String::from(sign);
    for (n, digit) in digits.chars().enumerate() {
        if n > 0 && (digits.len() - n).is_multiple_of(3) {
            out.push(group);
        }
        out.push(digit);
    }
    if !decimals.is_empty() {
        out.push(point);
        out.push_str(decimals);
    }
    out
}

/// The tray line for a balance.
pub fn credits_line(decimal: &str, english: bool) -> String {
    let amount = format_balance(decimal, english);
    if english {
        format!("Balance: {amount} credits")
    } else {
        format!("Guthaben: {amount} Credits")
    }
}

/// The toast when the balance falls below the operator's threshold.
pub fn low_credits_toast(decimal: &str, english: bool) -> Toast {
    let amount = format_balance(decimal, english);
    let (title, body) = if english {
        (
            "Your credits are running low".to_owned(),
            format!(
                "{amount} credits left. Use them sparingly or ask your administrators for more."
            ),
        )
    } else {
        ("Dein Guthaben wird knapp".to_owned(), format!("Noch {amount} Credits. Setze sie sparsam ein oder bitte die Administration um zusätzliche Credits."))
    };
    Toast { title, body, action: None }
}

/// Keeps the balance in the tray while the credit system is on and warns
/// once when it turns low.
#[derive(Default)]
pub struct CreditsTarget {
    /// Whether the last answer was `low`: the toast fires on the change to
    /// low (or a first answer that is low), never again until it recovers.
    low: Mutex<bool>,
}

impl CreditsTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        #[derive(Deserialize)]
        struct Me {
            user: User,
        }
        #[derive(Deserialize)]
        struct User {
            #[serde(default)]
            credits: Option<Credits>,
        }
        #[derive(Deserialize)]
        struct Credits {
            balance: String,
            #[serde(default)]
            low: bool,
        }
        let reply = ctx.fetch.get("api/v1/me/").await?;
        let me: Me = json_reply(&reply)?;
        let english = ctx.english();
        let low = me.user.credits.as_ref().is_some_and(|credits| credits.low);
        let was_low =
            std::mem::replace(&mut *self.low.lock().unwrap_or_else(PoisonError::into_inner), low);
        if let Some(credits) = me.user.credits.as_ref().filter(|_| low && !was_low) {
            ctx.sink.toast(low_credits_toast(&credits.balance, english));
        }
        let line = me.user.credits.map(|credits| credits_line(&credits.balance, english));
        ctx.sink.credits(line);
        Ok(Outcome::Again(Some(CREDITS_INTERVAL)))
    }
}

impl PollTarget for CreditsTarget {
    fn feature(&self) -> &'static str {
        "credits"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }

    fn disabled(&self, sink: &dyn Sink) {
        *self.low.lock().unwrap_or_else(PoisonError::into_inner) = false;
        sink.credits(None);
    }
}

// ---------------------------------------------------------------------------
// Running jobs.

#[derive(Debug, Deserialize)]
struct RunPage {
    #[serde(default)]
    runs: Vec<Run>,
}

#[derive(Debug, Deserialize)]
struct Run {
    id: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    tool: Option<RunTool>,
}

#[derive(Debug, Deserialize)]
struct RunTool {
    #[serde(default)]
    name: String,
}

impl Run {
    fn running(&self) -> bool {
        !FINISHED.contains(&self.status.as_str())
    }
}

/// The tray line for `count` running jobs; `None` when nothing runs.
pub fn running_line(count: usize, english: bool) -> Option<String> {
    match (count, english) {
        (0, _) => None,
        (1, false) => Some("1 Auftrag läuft".to_owned()),
        (1, true) => Some("1 job running".to_owned()),
        (n, false) => Some(format!("{n} Aufträge laufen")),
        (n, true) => Some(format!("{n} jobs running")),
    }
}

/// The toast for a tool run that finished; `None` for a canceled one
/// (the person canceled it themselves).
fn finished_toast(id: &str, tool: &str, status: &str, english: bool) -> Option<Toast> {
    let tool = if tool.trim().is_empty() { "UniAiKit" } else { tool.trim() };
    let (title, body) = match (status, english) {
        ("succeeded", false) => (format!("Fertig: {tool}"), "Das Ergebnis liegt im Verlauf."),
        ("succeeded", true) => (format!("Done: {tool}"), "The result is in your history."),
        ("failed", false) => (format!("Fehlgeschlagen: {tool}"), "Mehr dazu im Verlauf."),
        ("failed", true) => (format!("Failed: {tool}"), "See your history for details."),
        _ => return None,
    };
    let id: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
    Some(Toast { title, body: body.to_owned(), action: Some(format!("/history/{id}")) })
}

/// Counts running jobs and announces finished tool runs.
#[derive(Default)]
pub struct RunsTarget {
    /// Tool runs seen running, by id, with their tool's name. `None` before
    /// the first answer: what is already running then is noted, never toasted.
    watched: Mutex<Option<HashMap<String, String>>>,
}

impl RunsTarget {
    async fn run(&self, ctx: &Ctx<'_>) -> Result<Outcome, PollError> {
        let reply = ctx.fetch.get(RUNS_PATH).await?;
        let page: RunPage = json_reply(&reply)?;
        let english = ctx.english();
        let running = page.runs.iter().filter(|run| run.running()).count();
        ctx.sink.running(running_line(running, english));

        let mut watched = self.watched.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(previous) = watched.as_ref() {
            for run in page.runs.iter().filter(|run| !run.running()) {
                if let Some(name) = previous.get(&run.id) {
                    if let Some(toast) = finished_toast(&run.id, name, &run.status, english) {
                        let succeeded = run.status == "succeeded";
                        ctx.sink.pet_run_finished(succeeded, toast.action.clone());
                        ctx.sink.run_finished(toast);
                    }
                }
            }
        }
        *watched = Some(
            page.runs
                .iter()
                .filter(|run| run.kind == "tool" && run.running())
                .map(|run| {
                    (run.id.clone(), run.tool.as_ref().map(|t| t.name.clone()).unwrap_or_default())
                })
                .collect(),
        );
        let next = if running > 0 { MIN_INTERVAL } else { IDLE_INTERVAL };
        Ok(Outcome::Again(Some(next)))
    }
}

impl PollTarget for RunsTarget {
    fn feature(&self) -> &'static str {
        "desktop_enabled"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(self.run(ctx))
    }

    fn disabled(&self, sink: &dyn Sink) {
        *self.watched.lock().unwrap_or_else(PoisonError::into_inner) = None;
        sink.running(None);
    }
}

// ---------------------------------------------------------------------------
// The quick bar's switch.

/// Reports `features.quick_bar`; the shortcut follows it (`quick_bar.rs`).
pub struct QuickBarTarget;

impl PollTarget for QuickBarTarget {
    fn feature(&self) -> &'static str {
        "quick_bar"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(async move {
            ctx.sink.quick_bar(true);
            Ok(Outcome::Again(Some(CONFIG_TTL)))
        })
    }

    fn disabled(&self, sink: &dyn Sink) {
        sink.quick_bar(false);
    }
}

// ---------------------------------------------------------------------------
// Nibdive's switch.

/// Reports `features.computer_use`; the agent's shortcut follows it
/// (`screen_agent/pill.rs`).
pub struct ComputerUseTarget;

impl PollTarget for ComputerUseTarget {
    fn feature(&self) -> &'static str {
        "computer_use"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(async move {
            ctx.sink.computer_use(true);
            Ok(Outcome::Again(Some(CONFIG_TTL)))
        })
    }

    fn disabled(&self, sink: &dyn Sink) {
        sink.computer_use(false);
    }
}

/// Nib's profile, only the field read (`NibProfileEnvelope`).
#[derive(Deserialize)]
struct NibProfileReply {
    nib: NibProfile,
}

#[derive(Deserialize)]
struct NibProfile {
    #[serde(default)]
    equipped_outfit: Option<String>,
}

const NIB_PROFILE_PATH: &str = "api/v1/assistants/nib/";

pub struct NibPetTarget;

impl PollTarget for NibPetTarget {
    fn feature(&self) -> &'static str {
        "nib"
    }

    fn poll<'a>(&'a self, ctx: &'a Ctx<'a>) -> BoxFuture<'a, Result<Outcome, PollError>> {
        Box::pin(async move {
            ctx.sink.nib_pet(true);
            // The skin matters only while the window is on.
            if crate::nib_pet::enabled(ctx.store) {
                let reply = ctx.fetch.get(NIB_PROFILE_PATH).await?;
                let profile: NibProfileReply = json_reply(&reply)?;
                ctx.sink.nib_skin(profile.nib.equipped_outfit);
            }
            Ok(Outcome::Again(Some(CONFIG_TTL)))
        })
    }

    fn disabled(&self, sink: &dyn Sink) {
        sink.nib_pet(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balances_read_like_numbers() {
        assert_eq!(format_balance("42.00", false), "42");
        assert_eq!(format_balance("12.50", false), "12");
        assert_eq!(format_balance("90663.35", true), "90,663");
        assert_eq!(format_balance("90663.35", false), "90.663");
        assert_eq!(format_balance("9.99", false), "9,99");
        assert_eq!(format_balance("0.29", true), "0.29");
        assert_eq!(format_balance("-12.50", false), "-13");
        assert_eq!(format_balance("?", false), "?");
        assert_eq!(format_balance("0.00", false), "0");
        assert_eq!(format_balance("7", false), "7");
        assert_eq!(format_balance("-3.10", false), "-3,10");
        assert_eq!(credits_line("12.50", false), "Guthaben: 12 Credits");
        assert_eq!(credits_line("1.00", true), "Balance: 1 credits");
    }

    #[test]
    fn running_lines_count_jobs() {
        assert_eq!(running_line(0, false), None);
        assert_eq!(running_line(1, false).as_deref(), Some("1 Auftrag läuft"));
        assert_eq!(running_line(3, false).as_deref(), Some("3 Aufträge laufen"));
        assert_eq!(running_line(2, true).as_deref(), Some("2 jobs running"));
    }

    #[test]
    fn finished_runs_toast_with_a_link_to_their_history() {
        let done = finished_toast("r1", "Zusammenfassen", "succeeded", false);
        assert_eq!(
            done,
            Some(Toast {
                title: "Fertig: Zusammenfassen".into(),
                body: "Das Ergebnis liegt im Verlauf.".into(),
                action: Some("/history/r1".into()),
            })
        );
        let failed = finished_toast("a/b", "", "failed", true);
        assert_eq!(failed.as_ref().map(|t| t.title.as_str()), Some("Failed: UniAiKit"));
        assert_eq!(failed.and_then(|t| t.action).as_deref(), Some("/history/a%2Fb"));
        assert_eq!(finished_toast("r1", "X", "canceled", false), None);
        assert_eq!(finished_toast("r1", "X", "frozen", false), None, "unknown: no toast");
    }
}
