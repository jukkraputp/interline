/** AGY, Google's Antigravity, only ever helps. Sessions, remotes and add-ons are for the other two. */
export type Agent = 'claude' | 'codex' | 'agy' | /** Only a model behind an API, which answers and nothing more. */ 'assistant';
export type Access = 'read' | 'write';
export type OutputKind = 'text' | 'verdict';

/** One way to do a step: which engine, on which account, at what strength, in what role. */
export interface Worker {
  agent: Agent;
  account?: string;
  model?: string;
  effort?: string;
  role?: string;
}

export interface FailRule {
  goto: string;
  max: number;
}

interface StepBase {
  id: string;
  title: string;
}
export interface AgentStep extends StepBase, Worker {
  kind: 'agent';
  prompt: string;
  inputs: string[];
  access?: Access;
  output?: OutputKind;
  onFail?: FailRule;
}
export interface RaceStep extends StepBase {
  kind: 'race';
  prompt: string;
  inputs: string[];
  workers: Worker[];
}
export interface ShellStep extends StepBase {
  kind: 'shell';
  run: string;
  onFail?: FailRule;
}
export interface ApproveStep extends StepBase {
  kind: 'approve';
  /** Step to go back to when changes are asked for. Defaults to the nearest agent step before it. */
  onReject?: string;
}
export type Step = AgentStep | RaceStep | ShellStep | ApproveStep;

export interface Pipeline {
  id: string;
  name: string;
  description: string;
  /** Only for when the person asks for it by name. */
  manual?: boolean | undefined;
  /** The first step is always an agent step. Its session is the orchestrator for the whole run. */
  steps: Step[];
  source: 'personal' | 'project';
}

export interface Role {
  id: string;
  name: string;
  description: string;
  access: Access;
  output: OutputKind;
  body: string;
  source: 'personal' | 'project';
}

export type Billing = 'subscription' | 'api' | 'token' | 'local';
export interface Local { url: string; model: string; context: number | null }
export interface Account {
  id: string;
  agent: Agent;
  label: string;
  billing: Billing; /** A server of the person's own that stands behind it. */ local?: Local;
  /** Only for an assistant: where it is, and what the person wants it for. */ api?: { url: string; model: string; about: string };
  /** The shell variable its key or token comes from, when it is not Claude Code's usual one. */
  var?: string | null;
  /** null means the login this computer already uses. */
  dir: string | null;
}
export interface AccountStatus { /** The folder the login is read from. */ home: string; /** The CLI is too old to sign in from here. */ old: boolean;
  id: string;
  installed: boolean;
  loggedIn: boolean;
  detail: string;
  bridge: boolean;
  /** Codex runs the hook that lets messages into the work. */
  hook: boolean;
  problem: string;
  keyFound: boolean | null;
}

export interface Project {
  path: string;
  name: string;
  setup: string;
  test: string;
  copy: string[];
  account?: string | null;
  spawn: Remote['spawn'];
}
export interface Found { name: string; path: string; used: Agent | null; at: number }

export type AskStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
/** One job that a session handed to a helper through the bridge. */
export interface Ask {
  id: string; from: string; run?: string | null; step?: string | null; agent: Agent; account: string; role: string | null; model: string | null; access: Access; folder: string; task: string;
  status: AskStatus; activity: string; output: string; session: string | null; /** The session that it was a message to, and how far it has got. */ to?: string | null; post?: { title: string; got: 'no' | 'handed' | 'yes' | 'unsure'; waits: boolean; by: string; readAt?: number | null; backAt?: number | null } | null; branch: string | null; changed: string; blocked: string[];
  usage: { input: number; cached: number; output: number } | null; peakMb: number | null; startedAt: number; endedAt: number | null;
}
/** Something a session started and did not wait for. */
export interface Job { id: string; kind: 'command' | 'agent' | 'other'; name: string; about: string; who: string | null; state: 'running' | 'done' | 'failed' | 'stopped'; doing: string | null; steps: string[]; result: string; tokens: number; startedAt: number; endedAt: number | null; canStop: boolean }
/** A session as its own CLI knows it, with the bridge or without. */
/** Why a session that has stopped working is the person's to go on with. */
export type Needs = 'answer' | 'plan' | 'error' | 'quota' | 'cut' | 'look';
export interface Native {
  id: string; agent: Agent; account: string; folder: string; name: string | null; asked: string | null; state: 'working' | 'waiting' | 'idle';
  doing: string | null; waiting: string | null; pid: number | null; /** The app it is open in, when that is known. */ app: string | null; startedAt: number; background: boolean; needs: Needs | null; jobs: Job[];
}
/** A session that has the bridge. What it does by itself is not known here. */
export interface Run {
  native?: string | null; pid?: number;
  id: string; from: string; agent: Agent; folder: string; openedAt: number; closedAt: number | null; used: boolean;
  playbook: { id: string; name: string; steps: Step[]; at: number } | null;
  marks: { step: string; at: number }[];
}
export type Mode = 'ask' | 'edit' | 'auto' | 'plan' | /** Interline says yes to everything it asks for. */ 'free';
export interface Question { id: string; head: string; text: string; many: boolean; secret: boolean; options: { label: string; about: string; preview: string }[] }
/** Something a session waits for the person to decide. `always` is what "do not ask again" would cover. */
export interface Pending { id: string; kind: 'command' | 'edit' | 'helper' | 'plan' | 'question' | 'tool'; title: string; detail: string; why: string; always: string | null; /** What a yes for good would cover, if there can be one. */ rule: string | null; questions: Question[] }
/** A bug that was fixed before. The tests that came with the fix judge each try. */
export interface Case { id: string; name: string; folder: string; commit: string; prompt: string; check: string; tests: string[]; fit: 'checking' | 'good' | 'bad'; detail: string }
/** By case: how many tries passed, of how many. */
export interface Score { cases: Record<string, [number, number]>; seconds: number }
/** `target` is `step:<id>` or `role:<id>`. */
export interface Edit { target: string; before: string; after: string }
export interface Attempt extends Edit { why: string; score: Score | null; kept: boolean; refused: string }
export interface Effort {
  id: string; playbook: string; name: string; stage: 'running' | 'done' | 'stopped' | 'failed'; activity: string; repeats: number; rounds: number; maxTurns: number; turns: number; cases: string[];
  base: Score | null; attempts: Attempt[]; last: Score | null; chance: number | null; edits: Edit[]; saved: unknown[]; note: string; startedAt: number; endedAt: number | null;
}
export interface Improve { cases: Case[]; efforts: Effort[] }
/** Where the part about Interline stands in one account's own instructions. */
export interface Place { account: string; file: string; state: 'none' | 'same' | 'old' | 'broken' }
/** `id` is what the CLI is given, `full` what it then says it uses. */
export interface Model { id: string; full: string; name: string; about: string; efforts: Level[]; /** The level it works at when nobody has set one. */ effort: string | null }
export interface Level { id: string; about: string }
/** A session run from this page. */
export interface Talk {
  id: string; agent: Agent; account: string; folder: string; title: string; /** It runs on the maker's computers. */ cloud?: { env: string; told: boolean; linked: boolean }; mode: Mode; model: string | null; using: string | null; effort: string | null; usingEffort: string | null; /** Accounts whose quota its helpers have used. */ helped: string[]; /** Accounts it may call helpers on. null leaves that to the settings. */ helpers: string[] | null; /** What the person wrote about it for other sessions, and what stands there without that. */ about: string; recent: string; /** The session it is a part of. */ parent: string | null; state: 'working' | 'waiting' | 'idle'; native: string | null; forkFrom: string | null;
  /** What the person wrote for after this turn. */ queue: { id: string; text: string }[];
  pending: Pending[]; doing: string | null; /** Since when nothing has come in the middle of a turn. */ quiet: number | null; /** Why it cannot reach its model, while it tries again. */ snag: string | null; pid: number | null; jobs: Job[]; /** Handed to the maker's own app, and going on there. */ away: boolean; suggestion: string | null; needs: Needs | null; error: string | null; /** The quota ran out, and comes back then. */ full: number | null; /** Whether it goes on by itself then. null leaves that to the settings. */ goOn: boolean | null; createdAt: number; lastAt: number; trail: Trail;
}
/** Something that happened in a session, for its line on the first page. */
export interface Stop { at: number; kind: 'ask' | 'edit' | 'run' | 'helper' | 'end'; names: string[]; agent: Agent | null; /** When a helper was done. */ end: number | null; /** The session that asked, when it was not the person. */ from?: string }
/** With what its own edits came to. */
export interface Trail { stops: Stop[]; files: number; add: number; del: number }
export interface Item { id: string; at: number; kind: 'user' | 'text' | 'step' | 'note'; text: string; tool: string; /** For a message: who sent it, when that was not the person. */ detail: string; output: string; state: 'running' | 'done' | 'failed'; /** Pictures that a step brought back. */ media?: string[] }
export interface Remote { agent: Agent; account: string; path?: string | null; spawn: 'same-dir' | 'worktree' }
export interface RemoteStatus extends Remote { key: string; state: 'starting' | 'on' | 'you' | 'retrying'; detail: string; url: string | null; need: 'terminal' | 'account' | 'update' | null }
export interface Habit { accounts: Partial<Record<Agent, string>>; helpers: string[] | null }
export interface Settings { accounts: Partial<Record<Agent, string>>; keepAwake: boolean; hideSessions: boolean; skipUpdates: boolean; skipSuggestions: boolean; goOn: boolean; hideBar: boolean; thai: boolean; context: Room }
/** How long a conversation may get before the earlier part is summed up, in tokens. */
export interface Room { auto: boolean; compact: number; max: number }
export interface Update { stage: 'idle' | 'checking' | 'building' | 'ready' | 'failed'; latest: string | null; tagged: string | null; checkedAt: number | null; detail: string; blocked: string | null }

/** In MB. Zero means Interline works it out from this computer. */
export interface MemorySettings { budgetMb: number; stepLimitMb: number; reserveMb: number; maxAgents: number }
export interface Volume { totalMb: number; freeMb: number; reserveMb: number; setMb: number }
export interface Memory {
  totalMb: number; availableMb: number; interlineMb: number;
  items: { key: string; label: string; remote: boolean; currentMb: number; peakMb: number; processes: number }[];
  queue: { key: string; label: string; estimateMb: number; reason: string }[];
  settings: MemorySettings; limits: MemorySettings; disk: Volume;
}
export interface DiskEstimate { worktreeMb: number; filesMb: number; ignoredMb: number; claudeWorktreesMb: number }

export type What = { what: 'login'; account: string } | { what: 'connector'; account: string; name: string } | { what: 'remote'; key: string } | { what: 'cloud'; talk: string };
/** A CLI that is asking the person something. */
export interface Errand { id: string; what: What['what']; account?: string; name?: string; key_of?: string; talk?: string; state: 'running' | 'done' | 'failed' | 'away'; screen: string; url: string | null; key: boolean }
/** One limit of a plan. `used` is in percent, and `scope` a model or feature when it is not for everything. */
export interface Limit { minutes: number; scope: string | null; used: number; resetsAt: number | null }
export interface Reading { windows: Limit[]; note: string | null; at: number }
/** What the person wrote to a session open elsewhere, until it has read it. */
export interface Said { id: string; to: string; text: string; at: number; got: 'no' | 'handed' | 'yes' | 'unsure'; /** What it waits for before it leaves. */ doing: string; /** Why it never will be read. */ lost: string | null; media: string[] }
/** What someone may do with a session of another person. */
export interface Rights { see: 'no' | 'status' | 'talk' | 'all'; write: boolean; receive: 'ask' | 'auto'; /** How far a turn goes that began with a message nobody read. */ guard: 'own' | 'ask' | 'plan'; perHour: number; until: number | null }
/** `to` is `p:` and a person, or `t:` and a team. */
export interface Grant { to: string; rights: Rights; known: string[] }
export interface Shown { id: string; title: string; agent: Agent; state: 'working' | 'waiting' | 'idle'; see: Rights['see']; write: boolean; auto: boolean }
/** A message from one person to a session of another. */
/** What an agent here wants to say to a session of someone else. */
export interface Out { id: string; by: string; agent: string; to: string; name: string; title: string; text: string; at: number; /** The answer can be read in the Discord channel. */ shown: boolean }
export interface Note { id: string; from: string; name: string; /** The CLI, when an agent of theirs wrote it. */ agent?: string | null; session: string; text: string; at: number; stage: 'waits' | 'no' | 'in' | 'done' | 'lost'; auto: boolean; answer: string; doing: string }
export interface Friend { id: string; name: string; /** Added one by one, and not only through a team. */ friend: boolean; /** An invitation of theirs was used here, for this team or none. null when that is settled. */ joining: string | null; online: boolean; why: string; sessions: Shown[]; mine: Note[]; /** Teams of theirs that they want this one in. */ offers: { id: string; name: string; people: number }[] }
export interface Team { id: string; name: string; admin: string; mine: boolean; rights: Rights; members: { id: string; name: string }[]; /** Asked to join, without an answer yet. */ asked: string[] }
export interface People { on: boolean; ready: boolean; error: string | null; id: string | null; name: string; people: Friend[]; teams: Team[]; knocks: { id: string; name: string; team: string | null; at: number }[]; shares: Record<string, Grant[]>; inbox: Note[]; outbox: Out[]; /** Those whose sessions agents here may write to unasked. */ agents: string[] }
/** The bot in a channel of Discord. Its token stays in the engine. */
export interface Discord { /** Where sessions can be started in from there. */ folders: string[]; /** Sessions that start there ask for nothing. */ free: boolean; on: boolean; /** The person has it connected, though the line may be down at the moment. */ up: boolean; ready: boolean; error: string; bot: string; owner: string; places: { id: string; name: string; guild: string; server: string }[]; channel: string; invite: string; /** What stands under the person's own name there. `can` needs an application, and `away` means that the Discord app is not open. */ profile: { on: boolean; can: boolean; shown: boolean; away: boolean; error: string }; /** Those whose messages go in unasked. With `full` they count like the owner's own. */ trusted: { id: string; name: string; full: boolean }[]; /** The same by role. The role with the id of the server is everybody. */ open: { id: string; name: string; full: boolean }[]; roles: { id: string; name: string }[]; /** By session: the address of its thread. */ threads: Record<string, string> }
export type Push = { t: 'discord'; discord: Discord } | { t: 'people'; people: People } | { t: 'said'; said: Said[] } | { t: 'limits'; limits: Record<string, Reading> } | { t: 'errands'; errands: Errand[] } | { t: 'ask'; ask: Ask } | { t: 'run'; run: Run } | { t: 'sessions'; sessions: Native[] } | { t: 'pins'; pins: string[]; order: string[]; later: string[] } | { t: 'remotes'; remotes: RemoteStatus[] } | { t: 'memory'; memory: Memory } | { t: 'library' } | { t: 'improve'; improve: Improve } | { t: 'update'; update: Update } | { t: 'talk'; talk: Talk } | { t: 'talkgone'; id: string } | { t: 'item'; talk: string; item: Item } | { t: 'words'; talk: string; text: string };

/** A skill or an agent, as an account's CLI finds it. */
export interface KitEntry { name: string; about: string; from: 'own' | 'shared' | 'plugin' | 'cli'; plugin: string | null; path: string; on: boolean; canSwitch: boolean; problem: string }
export interface Plugin { id: string; name: string; about: string; version: string; source: string; installed: boolean; on: boolean; project: boolean; path: string | null; parts: { skills: number; agents: number; commands: number; hooks: boolean; connectors: number } | null }
export interface Shop { plugins: Plugin[]; markets: { name: string; source: string; own: boolean }[]; problems: string[] }
export interface Connector { name: string; from: 'own' | 'plugin' | 'vendor' | 'bridge'; plugin: string | null; at: string; given: string[]; on: boolean; canSwitch: boolean; state: 'ok' | 'auth' | 'failed' | 'waiting' | null; detail: string; tools: number | null; remote: boolean }
export interface Call { kind: 'skill' | 'agent' | 'command'; name: string; about: string; /** What may come after the name. */ hint: string; /** The words that call it. */ write: string }
