# Interline

[English](README.md)

สะพานระหว่าง Claude Code กับ Codex บนเครื่องของคุณ คุณคุยกับแต่ละตัวผ่านแอพของเจ้านั้นตามปกติ (แอพ Claude หรือ ChatGPT บนมือถือ เว็บ หรือ terminal) แล้ว session นั้นเรียกอีกฝั่งมาช่วยได้

Interline ทำสี่อย่างเท่านั้น

1. เปิดและเฝ้ารีโมตทางการของแต่ละเจ้า
2. ติดเครื่องมือสองตัวให้ทั้งสอง CLI: `ask` เรียกอีกฝั่ง และ `playbook` อ่านขั้นตอนของคุณ
3. แยกหลายบัญชี
4. คุม RAM และดิสก์ของผู้ช่วยที่ถูกเรียก

ชื่อมาจากข้อตกลง interline ของสายการบิน: ถือตั๋วของเจ้าเดิม แต่ต่อไปอีกสายได้

บทสนทนาไม่ผ่าน Interline มันเห็นเฉพาะโจทย์และรายงานที่ข้ามสะพาน ข้อมูลทั้งหมดอยู่ที่ `~/.interline`

## ติดตั้ง (macOS)

ต้องมี `git`, `claude`, `codex` และ Rust 1.95 ขึ้นไป (`brew install rust`)

```sh
cargo install --git https://github.com/jukkraputp/interline --locked
interline
```

ถ้าเรียก `interline` ไม่เจอ ให้เพิ่ม `~/.cargo/bin` ใน PATH หน้าตั้งค่าอยู่ที่ http://127.0.0.1:4517

| คำสั่ง | ทำอะไร |
|---|---|
| `interline` | เปิดสะพานและรีโมต ต้องวิ่งอยู่ตลอดที่ใช้งาน |
| `interline autostart on` | วิ่งเบื้องหลังและเปิดเองเมื่อล็อกอินเข้า Mac (`off` เพื่อยกเลิก) |
| `interline accounts` | ดูบัญชี สถานะล็อกอิน และสะพาน |
| `interline login <id>` | ล็อกอินผ่าน CLI ตัวจริง |
| `interline remote <id> <path>` | เปิดรีโมต Claude ใน terminal เพื่อตอบคำถามยืนยันครั้งแรก |

## ตั้งค่าครั้งแรก

1. **ติดสะพาน** หน้าบัญชี กดติดสะพานทั้ง Claude และ Codex แล้วเปิด session ใหม่ session ที่เปิดค้างอยู่จะยังไม่เห็นเครื่องมือ
2. **รีโมต Claude** หน้าโปรเจกต์ เลือกจากรายการ git repository ในเครื่อง หรือวาง path แล้วกดเปิดรีโมต แต่ละโปรเจกต์เปิดแยกกัน ครั้งแรก Claude Code จะถามว่าเชื่อถือโฟลเดอร์และเปิดใช้รีโมตไหม ให้ตอบในหน้าต่าง terminal ที่เปิดขึ้นมา แล้วกด Ctrl+C รีโมตจะเปิดต่อให้เอง จากนั้นเลือก session ในแอพ Claude แท็บ Code
3. **รีโมต Codex** ทางที่ OpenAI ระบุไว้คือเปิดจากแอพ ChatGPT บน Mac แล้วจับคู่มือถือ ถ้าใช้ทางนี้ ไม่ต้องเปิดรีโมต Codex ใน Interline อีก ส่วนปุ่มในหน้าบัญชีใช้ `codex remote-control` ซึ่ง CLI ยังระบุว่าทดลองใช้ เหมาะกับบัญชีที่สองหรือเครื่องที่ไม่มีแอพ ครั้งแรก Codex คัดลอกโปรแกรมของตัวเองราว 420 MB

รีโมตทั้งสองเจ้าใช้ได้กับการล็อกอินด้วย subscription ไม่ใช่ API key และ Mac ต้องไม่หลับ มีตัวเลือกกัน Mac หลับในหน้าบัญชี

## ใช้งาน

พิมพ์กับ session ไหนก็ได้

- ให้ Codex รีวิวที่แก้ไปทั้งหมดก่อน commit
- ถาม Claude ว่าแนวทางนี้มีจุดอ่อนตรงไหน
- ใช้ playbook Feature ทำหน้า export เป็น CSV

session ที่คุณเปิดคือ orchestrator มันใช้ skills, MCP และ CLAUDE.md หรือ AGENTS.md ของตัวเองครบ ส่วนผู้ช่วยเริ่ม context ใหม่ เห็นแค่โจทย์กับไฟล์ในโฟลเดอร์ และเรียกต่ออีกทอดไม่ได้

| ผู้ช่วย | อ่านอย่างเดียว (ค่าเริ่มต้น) | แก้ไฟล์ได้ |
|---|---|---|
| Claude | มีแค่ Read, Glob, Grep | แก้ในโฟลเดอร์ รันคำสั่งใน sandbox |
| Codex | sandbox แบบ read-only | sandbox เขียนได้เฉพาะโฟลเดอร์ |

ผู้ช่วยไม่มีเน็ต และ commit ไม่ได้ อะไรที่เกินนี้มันจะรายงานกลับให้ session ของคุณทำ ซึ่งจะขออนุมัติคุณในแอพตามปกติ ถ้าขอให้ทำแยก ผู้ช่วยทำใน worktree ของตัวเองและทิ้งผลไว้เป็น branch

## Playbook

คู่มือที่บอกว่า step ไหนใช้ตัวไหน แก้ในหน้าเว็บหรือไฟล์ใน `~/.interline/pipelines` ถ้าวางไว้ที่ `.interline/pipelines` ในโปรเจกต์ ไฟล์นั้นจะใช้แทนไฟล์ส่วนตัวที่ชื่อเดียวกัน

```yaml
name: Feature
steps:
  - id: plan
    title: วางแผน
    kind: agent                # agent | race | shell | approve
    agent: claude              # step แรก = session ที่ควรเปิด
    access: read
    prompt: Write an implementation plan.
  - { id: ok, title: อนุมัติแผน, kind: approve }
  - id: code
    title: เขียน
    kind: agent
    agent: codex
    account: codex-work        # ไม่ใส่ = บัญชีของผู้ช่วยในหน้าบัญชี
    access: write
    inputs: [plan]             # ผลของ step ก่อนหน้า หรือ diff
    prompt: Implement the plan.
  - id: review
    title: รีวิว
    kind: agent
    agent: claude
    role: code-reviewer        # ไม่ใส่ = general
    inputs: [diff]
    prompt: Review the diff.
    onFail: { goto: code, max: 3 }
```

orchestrator เป็นคนอ่านและทำตาม Interline ไม่ได้บังคับลำดับ จำนวนรอบ หรือจุดที่ให้คุณอนุมัติ ถ้าข้ามไม่ได้จริงๆ ให้ใช้ hook หรือ permission ของ CLI นั้น

บทบาทอยู่ที่ `~/.interline/roles/*.md` กฎที่ใส่ให้ผู้ช่วยทุกตัวอยู่ที่ `~/.interline/rules.md`

## บัญชี

แต่ละบัญชีคือโฟลเดอร์ที่ส่งให้ CLI ผ่าน `CLAUDE_CONFIG_DIR` หรือ `CODEX_HOME` Interline ไม่สลับบัญชีเองเมื่อโควตาหมด บัญชีใหม่เริ่มจากการตั้งค่าว่าง และต้องติดสะพานเอง

บัญชี Claude แต่ละบัญชีเลือกวิธีล็อกอินได้สามแบบในหน้าบัญชี

| วิธี | มาจาก | คิดเงินจาก | รีโมต |
|---|---|---|---|
| Subscription (ค่าเริ่มต้น) | การล็อกอินของ CLI | แพ็กเกจ | ได้ |
| OAuth token | `CLAUDE_CODE_OAUTH_TOKEN` ใน shell สร้างด้วย `claude setup-token` | แพ็กเกจ | ไม่ได้ |
| API key | `ANTHROPIC_API_KEY` ใน shell | ตามที่ใช้ | ไม่ได้ |

ถ้ามีหลาย key ให้ตั้งชื่อตัวแปรต่างกันแล้วใส่ชื่อนั้นในบัญชี ตัวเลือกนี้มีผลกับผู้ช่วยและรีโมตที่ Interline เปิด ไม่มีผลกับ session ที่คุณเปิดเอง แบบที่ไม่ได้เลือกจะไม่ถูกใช้แม้ shell จะตั้งไว้ และ Interline จะไม่เปิดผู้ช่วยถ้าการคิดเงินจะไม่ตรงกับที่เลือก

Interline ไม่บันทึก key หรือ token ลงดิสก์และไม่แสดงออกมา มันอ่านตัวแปรจาก environment ของตัวเองหรือจาก login shell ของคุณ เก็บไว้ในหน่วยความจำ แล้วส่งให้ `claude`

การติดสะพานเขียนลงการตั้งค่าของ CLI นั้น: Claude ผ่าน `claude mcp add --scope user` ส่วน Codex เพิ่ม `[mcp_servers.interline]` ใน `config.toml` และเก็บไฟล์เดิมไว้ที่ `config.toml.before-interline` ปุ่มถอดสะพานเอาออกให้ทั้งสองแบบ

## RAM และดิสก์

ตัว Interline ใช้ราว 5 MB บวกราว 4 MB ต่อ session ที่ติดสะพาน ที่กินจริงคือ CLI จึงวัดทั้งต้นไม้โปรเซส

| ขีดจำกัด | ค่าอัตโนมัติ | เมื่อถึง |
|---|---|---|
| งบรวม นับรีโมตด้วย | 60% ของ RAM | ผู้ช่วยใหม่เข้าคิว |
| เพดานต่อผู้ช่วย | 40% ของ RAM | หยุดผู้ช่วยตัวนั้นพร้อมทุกอย่างที่มันเปิด |
| กันไว้ให้เครื่อง | 10% (0.5 ถึง 4 GB) | ผู้ช่วยใหม่ยังไม่เริ่ม |
| วิ่งพร้อมกัน | 4 ตัว | ผู้ช่วยใหม่เข้าคิว |
| ดิสก์ที่ต้องเหลือ | 5% (2 ถึง 20 GB) | ผู้ช่วยใหม่เข้าคิว ถ้าใกล้เต็มจะหยุดตัวที่วิ่งอยู่ |

session ที่คุณเปิดเองไม่ถูกหยุด ตัวเลข RAM เป็นผลรวม RSS จึงสูงกว่าที่ใช้จริงเล็กน้อยเมื่อหลายโปรเซสใช้หน่วยความจำร่วมกัน

## พัฒนาต่อ

```sh
cargo test
cargo build && node --test tests/interline.test.mjs   # ขับ claude และ codex ตัวจริงกับ model API จำลอง ไม่ใช้โควตา
cd web && npm install && npm run build              # แก้หน้าเว็บ แล้ว cargo build ใหม่
```

รันเทสต์ชุดนี้หลังอัปเกรด CLI เพราะสองจุดอาจเปลี่ยนได้โดยไม่แจ้ง: `--permission-prompt-tool stdio` ของ Claude Code ที่เอกสารไม่ได้อธิบาย และ `remoteControl/*` ของ Codex ที่ยังเป็น API ทดลอง

ทดสอบกับ Claude Code 2.1.357 และ Codex 0.180.0 บน macOS (Apple silicon) และ Linux โดยใช้ model API จำลอง รีโมตยังไม่เคยลองกับบัญชีจริง และยังไม่เคยลองการเปิดเองตอนล็อกอิน

สัญญาอนุญาต [MIT](LICENSE) โปรเจกต์ส่วนตัว ไม่เกี่ยวข้องกับ Anthropic หรือ OpenAI ฟอนต์และไลบรารีในหน้าเว็บอยู่ภายใต้สัญญาอนุญาตของตัวเอง ดูที่ `web/THIRD_PARTY_LICENSES.txt`
