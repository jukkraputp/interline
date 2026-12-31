//! How much of each account's plan is used up. The CLI of the account is asked, which asks its maker: no message is sent
//! and no quota is used. Only while a page is open, and nothing is kept.
use crate::lang::tr;
use crate::say;
use crate::accounts;
use crate::bridge::{Bridge, now};
use crate::error::user;
use crate::host::line;
use crate::paths::HOME;
use crate::proc::{self, Keep};
use crate::types::*;
use anyhow::Result;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// One limit of a plan, such as that of the last five hours.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub minutes: u64,
    /// The model or feature it is for. None is for everything.
    pub scope: Option<String>,
    /// Percent.
    pub used: f64,
    pub resets_at: Option<u64>,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub windows: Vec<Window>,
    /// Why there are none to show.
    pub note: Option<String>,
    pub at: u64,
}

/// A reading is asked for again after this long, or sooner once the account has been used.
const OLD: u64 = 10 * 60_000;
const SOON: u64 = 90_000;

pub struct Limits { bridge: Arc<Bridge>, who: Mutex<BTreeMap<String, String>>, all: Mutex<BTreeMap<String, Reading>>, asking: tokio::sync::Mutex<()> }
impl Limits {
    pub fn new(bridge: Arc<Bridge>) -> Arc<Limits> { Arc::new(Limits { bridge, who: Mutex::default(), all: Mutex::default(), asking: tokio::sync::Mutex::default() }) }
    pub fn all(&self) -> BTreeMap<String, Reading> { self.all.lock().unwrap().clone() }
    pub async fn watch(self: Arc<Self>) {
        tokio::time::sleep(Duration::from_secs(3)).await;
        loop {
            self.bridge.memory.watched().await;
            for a in accounts::load().unwrap_or_default() { self.same(&a); if self.due(&a) { let _ = self.read(&a).await; } }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    }
    /// What is known of every account, asked for again where that is old. Not every time: each takes a second or two.
    pub async fn fresh(&self) -> BTreeMap<String, Reading> {
        for a in accounts::load().unwrap_or_default() { self.same(&a); if self.due(&a) { let _ = self.read(&a).await; } }
        self.all()
    }
    /// What was known of an account is another person's, or another plan's, once somebody else is signed in to it.
    fn same(&self, a: &Account) {
        let Some(now) = accounts::signed_in(a) else { return };
        let before = self.who.lock().unwrap().insert(a.id.clone(), now.clone());
        if accounts::switched(before.as_ref(), Some(&now)) { accounts::recheck(&a.id); crate::host::models::forget(&a.id); self.forget(&a.id); }
    }
    fn due(&self, a: &Account) -> bool {
        let (all, id) = (self.all.lock().unwrap(), a.id.as_str());
        let Some(r) = all.get(id) else { return true };
        let (now, age) = (now(), now().saturating_sub(r.at));
        // Google lets a person's own usage be checked this way, but not often and on a clock. So: after it was used.
        if a.agent == Agent::Agy { return age > OLD && self.bridge.spent(id); }
        age > OLD || age > SOON && (self.bridge.spent(id) || r.windows.iter().any(|w| w.resets_at.is_some_and(|t| t < now)))
    }
    /// After an account signs in another way it may be on another plan.
    pub fn forget(&self, id: &str) { self.all.lock().unwrap().remove(id); }
    pub async fn read(&self, a: &Account) -> Result<()> {
        // One at a time: each starts the CLI for a second or two.
        let _one = self.asking.lock().await;
        self.bridge.unspent(&a.id);
        let mut got = if a.billing == Billing::Local { Reading { note: Some(tr("Uses a local model, with no quota", "ใช้โมเดลในเครื่อง ไม่มีโควตา").into()), ..Reading::default() } } else if a.billing == Billing::Api { Reading { note: Some(tr("Billed by use, with no plan quota", "คิดเงินตามที่ใช้ ไม่มีโควตาแบบแพ็กเกจ").into()), ..Reading::default() } } else {
            ask(a).await.unwrap_or_else(|e| Reading { note: Some(say!("Could not read the quota: {e}", "อ่านโควตาไม่ได้: {e}")), ..Reading::default() })
        };
        got.at = now();
        {
            let mut all = self.all.lock().unwrap();
            // The last good numbers say more than that they could not be read again.
            if got.windows.is_empty() && let Some(old) = all.get(&a.id).filter(|o| !o.windows.is_empty() && got.at.saturating_sub(o.at) < 6 * OLD) { got.windows.clone_from(&old.windows); }
            all.insert(a.id.clone(), got);
        }
        self.bridge.push(&Push::Limits { limits: self.all() });
        Ok(())
    }
}
async fn ask(a: &Account) -> Result<Reading> {
    if a.agent == Agent::Agy { return ask_agy(a).await; }
    line::with(a, false, Duration::from_secs(30), async |l| Ok(match a.agent {
        Agent::Claude => claude(&l.ask("get_usage", json!({ "skip_behaviors": true })).await?),
        Agent::Codex => codex(&l.ask("account/rateLimits/read", Value::Null).await?),
        Agent::Agy | Agent::Assistant => return Err(accounts::not_for_agy()),
    })).await
}
/// AGY's own command for it. It asks no model.
async fn ask_agy(a: &Account) -> Result<Reading> {
    let mut c = proc::command(accounts::bin(a.agent), &HOME, &accounts::env_for(a));
    c.args(["usage", "--json"]);
    let Ok(d) = tokio::time::timeout(Duration::from_secs(40), proc::run(c, Keep::Tail(200_000))).await else { return Err(user(tr("AGY did not answer within 40 seconds", "AGY ไม่ตอบภายใน 40 วินาที"))) };
    let d = d?;
    let v: Value = d.out.find('{').and_then(|i| serde_json::from_str(d.out[i..].trim()).ok()).unwrap_or_default();
    if d.code != 0 || !v["response"].is_string() { return Ok(Reading { note: Some(tr("Could not read the quota from AGY. It has to be 1.5.22 or later. Update it with agy update", "อ่านโควตาจาก AGY ไม่ได้ ต้องใช้รุ่น 1.5.22 ขึ้นไป อัปเดตด้วย agy update").into()), ..Reading::default() }); }
    Ok(agy(&v))
}
/// Rows of group, limit, what is left and when it is full again, with tabs between: "Gemini Models", "Weekly Limit Remaining", "44%", a time.
/// A limit that does not count at the moment says so in place of the percentage, and is left out.
fn agy(v: &Value) -> Reading {
    let windows: Vec<Window> = v["response"].as_str().unwrap_or_default().lines().filter_map(|l| {
        let p: Vec<&str> = l.split('\t').map(str::trim).collect();
        let [group, limit, left, ..] = p[..] else { return None };
        let left: f64 = left.strip_suffix('%')?.trim().parse().ok()?;
        let limit = limit.to_lowercase();
        let minutes = if limit.contains("week") { 7 * 24 * 60 } else if limit.contains("five hour") || limit.contains("5-hour") || limit.contains("5 hour") { 300 } else { 0 };
        let scope = ["models", "Models"].iter().find_map(|w| group.strip_suffix(w)).unwrap_or(group).trim().replace(" and ", " / ");
        Some(Window { minutes, scope: Some(scope), used: (100.0 - left).clamp(0.0, 100.0), resets_at: p.get(3).and_then(|t| crate::sessions::when(&json!(t))).filter(|t| *t > 0) })
    }).collect();
    let note = windows.is_empty().then(|| tr("AGY did not give the quota of this account. For an API key or a company account, see Google AI Studio or Google Cloud", "AGY ไม่ได้บอกโควตาของบัญชีนี้ ถ้าเป็นบัญชีแบบ API key หรือขององค์กร ให้ดูที่ Google AI Studio หรือ Google Cloud").to_string());
    Reading { windows, note, at: 0 }
}
/// When AGY's quota is back: the last of the limits that are used up for the kind of model it was on. It does not say so itself.
pub async fn agy_back(a: &Account, model: Option<&str>) -> Option<u64> {
    let r = ask_agy(a).await.ok()?;
    let gemini = model.is_none_or(|m| m.to_lowercase().contains("gemini"));
    r.windows.iter().filter(|w| w.used >= 99.5 && w.scope.as_deref().is_some_and(|s| s.contains("Gemini") == gemini)).filter_map(|w| w.resets_at).filter(|t| *t > now()).max()
}
fn claude(v: &Value) -> Reading {
    let r = &v["rate_limits"];
    let one = |w: &Value, minutes: u64, scope: Option<&str>| Some(Window { minutes, scope: scope.map(String::from), used: w["utilization_precise"].as_f64().or(w["utilization"].as_f64())?, resets_at: crate::sessions::when(&w["resets_at"]) });
    const WEEK: u64 = 7 * 24 * 60;
    let mut windows: Vec<Window> = [("five_hour", 300, None), ("seven_day", WEEK, None), ("seven_day_opus", WEEK, Some("Opus")), ("seven_day_sonnet", WEEK, Some("Sonnet"))].into_iter().filter_map(|(k, m, s)| one(&r[k], m, s)).collect();
    for m in r["model_scoped"].as_array().into_iter().flatten() {
        let name = m["display_name"].as_str().unwrap_or_default();
        if !name.is_empty() && !windows.iter().any(|w| w.scope.as_deref() == Some(name)) { windows.extend(one(m, WEEK, Some(name))); }
    }
    let note = windows.is_empty().then(|| if v["rate_limits_available"] == false { tr("This way of signing in does not let the quota be read", "การล็อกอินแบบนี้ไม่ให้อ่านโควตา") } else { tr("Claude Code cannot read the quota right now", "Claude Code ยังอ่านโควตาไม่ได้ตอนนี้") }.to_string());
    Reading { windows, note, at: 0 }
}
fn codex(v: &Value) -> Reading {
    // The plan's own limit first, then those of single models or features.
    let main = v["rateLimits"]["limitId"].as_str().unwrap_or("codex");
    let others = v["rateLimitsByLimitId"].as_object().into_iter().flatten().filter(|(k, _)| *k != main).map(|(k, x)| (x, Some(x["limitName"].as_str().unwrap_or(k).to_string())));
    let windows: Vec<Window> = std::iter::once((&v["rateLimits"], None)).chain(others).flat_map(|(x, scope)| ["primary", "secondary"].into_iter().filter_map(move |k| {
        let w = &x[k];
        Some(Window { minutes: w["windowDurationMins"].as_u64().unwrap_or(0), scope: scope.clone(), used: w["usedPercent"].as_f64()?, resets_at: w["resetsAt"].as_u64().map(|t| t * 1000) })
    })).collect();
    let note = windows.is_empty().then(|| tr("Codex did not give the quota of this account", "Codex ไม่ได้บอกโควตาของบัญชีนี้").to_string());
    Reading { windows, note, at: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_what_agy_prints() {
        // As people have posted it: https://github.com/wassim-azi/agy-powerline/issues/328
        let r = agy(&json!({ "response": "Gemini Models\tWeekly Limit Remaining\t44%\t2026-12-08T07:58:22Z\nGemini Models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z\nClaude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-06T17:04:14Z\nClaude and GPT models\tFive Hour Limit Remaining\tdisabled\t\n" }));
        assert_eq!(r.windows.iter().map(|w| (w.minutes, w.scope.as_deref().unwrap(), w.used, w.resets_at)).collect::<Vec<_>>(), [(10080, "Gemini", 56.0, Some(1_796_716_702_000)), (300, "Gemini", 0.0, None), (10080, "Claude / GPT", 100.0, Some(1_796_576_654_000))]);
        assert!(agy(&json!({ "response": "Account: x" })).note.is_some());
    }
    #[test]
    fn reads_what_each_cli_answers() {
        let c = claude(&json!({ "rate_limits_available": true, "rate_limits": { "five_hour": { "utilization": 42, "utilization_precise": 42.4, "resets_at": "2026-12-24T03:00:24.248913+00:00" }, "seven_day": { "utilization": 71, "resets_at": null }, "seven_day_opus": null, "model_scoped": [{ "display_name": "Fable", "utilization": 3, "resets_at": null }] } }));
        assert_eq!(c.windows.iter().map(|w| (w.minutes, w.scope.as_deref(), w.used)).collect::<Vec<_>>(), [(300, None, 42.4), (10080, None, 71.0), (10080, Some("Fable"), 3.0)]);
        assert_eq!((c.windows[0].resets_at, c.note), (Some(1_798_081_224_248), None));
        assert!(claude(&json!({ "rate_limits_available": false, "rate_limits": null })).note.is_some_and(|n| n.contains("does not let")));
        let w = |p: f64, m: u64| json!({ "usedPercent": p, "windowDurationMins": m, "resetsAt": 1_798_095_513u64 });
        let x = codex(&json!({ "rateLimits": { "limitId": "codex", "primary": w(33.0, 300), "secondary": w(64.0, 10080) }, "rateLimitsByLimitId": { "codex": { "primary": w(33.0, 300) }, "spark": { "limitName": "Spark", "primary": w(5.0, 1440) } } }));
        assert_eq!(x.windows.iter().map(|w| (w.minutes, w.scope.as_deref(), w.used)).collect::<Vec<_>>(), [(300, None, 33.0), (10080, None, 64.0), (1440, Some("Spark"), 5.0)]);
        assert_eq!(x.windows[0].resets_at, Some(1_798_095_513_000));
    }
}
