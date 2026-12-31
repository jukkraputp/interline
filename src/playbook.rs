//! Turns a pipeline into instructions for the session that runs it. Interline does not walk the
//! steps itself: the session the person opened does, in its own app, and hands work over with `ask`.
use crate::types::*;

pub fn list(pipelines: &[Pipeline], roles: &[Role]) -> String {
    let (named, open): (Vec<&Pipeline>, Vec<&Pipeline>) = pipelines.iter().partition(|p| p.manual);
    let p = open.iter().map(|p| format!("- {}: {} ({})", p.id, p.description, p.steps.iter().map(Step::title).collect::<Vec<_>>().join(" > "))).collect::<Vec<_>>().join("\n");
    let r = roles.iter().map(|r| format!("- {}: {}", r.id, r.description)).collect::<Vec<_>>().join("\n");
    // Without a description, so that nothing here speaks for using one.
    let kept = if named.is_empty() { String::new() } else { format!("\n\nKept for when the person asks for one by name. Do not pick or suggest these yourself:\n{}", named.iter().map(|p| format!("- {} ({})", p.id, p.name)).collect::<Vec<_>>().join("\n")) };
    format!("Playbooks (call this tool again with `name` to get the steps):\n{}{kept}\n\nRoles for `ask`:\n{}", if p.is_empty() { "(none)" } else { &p }, if r.is_empty() { "(none)" } else { &r })
}

fn how(w: &Worker, access: Access, judge: bool, more: &str) -> String {
    let access = if w.agent == Agent::Assistant { Access::Read } else { access };
    let mut a = vec![format!("agent \"{}\"", w.agent.id()), format!("access \"{}\"", if access == Access::Write { "write" } else { "read" })];
    for (k, v) in [("role", &w.role), ("model", &w.model), ("effort", &w.effort), ("account", &w.account)] { if let Some(v) = v { a.push(format!("{k} \"{v}\"")); } }
    if judge { a.push("diff_from set to the commit you started from".into()); }
    if w.agent == Agent::Assistant { a.push("files set to the files it needs to see, since it cannot open any".into()); }
    if !more.is_empty() { a.push(more.into()); }
    a.join(", ")
}
fn give(inputs: &[String]) -> String {
    let v: Vec<_> = inputs.iter().map(|i| if i == "diff" { "the diff (set diff_from to the commit you started from)".to_string() } else { format!("the result of step {i}") }).collect();
    if v.is_empty() { String::new() } else { format!(" Include {}.", v.join(" and ")) }
}

pub fn write(p: &Pipeline, roles: &[Role], caller: Agent, test: &str) -> String {
    let role = |w: &Worker| w.role.as_ref().and_then(|id| roles.iter().find(|r| r.id == *id));
    let mut out = format!("Playbook \"{}\". You are the orchestrator: do step 1 yourself and see the others through, in order. Note the current commit (git rev-parse HEAD) before you start.\n", p.name);
    if p.lead().worker.agent != caller {
        out += &format!("It was written to be started from {}. You are {}, so take the orchestrator's place here.\n", p.lead().worker.agent.name(), caller.name());
    }
    for (i, s) in p.steps.iter().enumerate() {
        out += &format!("\n{}. {} [{}]\n", i + 1, s.title(), s.id());
        out += &match s {
            Step::Agent(a) if i == 0 => a.prompt.trim().to_string(),
            Step::Agent(a) => {
                let r = role(&a.worker);
                let judge = a.output.or(r.map(|r| r.output)) == Some(OutputKind::Verdict);
                let access = a.access.or(r.map(|r| r.access)).unwrap_or(Access::Read);
                let inputs: Vec<_> = a.inputs.iter().filter(|i| !(judge && *i == "diff")).cloned().collect();
                format!("Call `ask` with {}.\nIts task: {}{}{}", how(&a.worker, access, judge, ""), a.prompt.trim(), give(&inputs),
                    if judge { "\nGive it only the original task and these materials. Do not add your own view of the change: it is there to disagree with you." } else { "\nWrite the task so it stands alone: the goal, constraints you found, relevant files, and what done looks like." })
            }
            Step::Race(r) => format!("Give the same task to {} helpers, each with `isolated` true:\n{}\nTask: {}{}\nThen show the person both results side by side and let them pick. Merge the branch they picked with git, and delete the others.",
                r.workers.len(), r.workers.iter().map(|w| format!("- `ask` with {}", how(w, Access::Write, false, "isolated true"))).collect::<Vec<_>>().join("\n"), r.prompt.trim(), give(&r.inputs)),
            Step::Shell(c) => {
                let line = c.run.replace("{{project.test}}", test);
                if line.trim().is_empty() { "This project has no test command set. Find the right one in the repository and run it, or tell the person that nothing was tested.".into() } else { format!("Run: {}", line.trim()) }
            }
            Step::Approve(_) => "Stop here. Show the person the result so far and wait for their answer. Do not go on without a clear yes. If they want changes, make them and ask again.".into(),
        };
        if let Some(f) = s.on_fail() { out += &format!("\nIf it does not pass, go back to step {} with what failed, and come through here again. At most {} rounds. After that, or if you think the check itself is wrong, stop and let the person decide. Never call a failed check passed.", f.goto, f.max); }
        out.push('\n');
    }
    let own: Vec<_> = p.steps.iter().enumerate().filter(|(i, s)| *i == 0 || !matches!(s, Step::Agent(_) | Step::Race(_))).map(|(_, s)| s.id()).collect();
    out += &format!("\nThe person can watch the route of this work. When you start a step you do yourself ({}), call `playbook` with name \"{}\" and its id as `step`, also when you come back to it. For the other steps, pass the id as `step` to `ask`. When all is finished, call it with `step` \"{}\".\n", own.join(", "), p.id, crate::bridge::DONE);
    out + "\nAt the end, tell the person what changed, what was checked and how, and what is left for them. Do not push or merge into their main branch unless they ask."
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_pipeline_reads_as_instructions() {
        let p = crate::library::parse_pipeline("feature", include_str!("../defaults/pipelines/feature.yaml"), Source::Personal).unwrap();
        let r = crate::library::parse_role("code-reviewer", include_str!("../defaults/roles/code-reviewer.md"), Source::Personal).unwrap();
        let t = write(&p, &[r], Agent::Claude, "npm test");
        for want in ["wait for their answer", "agent \"codex\", access \"write\"", "Run: npm test", "role \"code-reviewer\"", "diff_from", "At most 3 rounds", "Do not add your own view", "(plan, approve-plan, test)"] { assert!(t.contains(want), "{want}\n{t}"); }
        assert!(!t.contains("take the orchestrator's place"));
        assert!(write(&p, &[], Agent::Codex, "").contains("take the orchestrator's place"));
    }
}
