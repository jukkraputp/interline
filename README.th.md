<div align="center">

<img src="docs/icon.png" width="96" height="96" alt="">

# Interline

**ให้ session ของ Claude Code กับ Codex ที่เปิดอยู่คุยกันเองได้**

[![Latest release](https://img.shields.io/github/v/release/jukkraputp/interline?label=release&color=d97757)](https://github.com/jukkraputp/interline/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-74b3a5)](LICENSE)
![ใช้ได้บน macOS, Windows และ Linux](https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-4a4a46)

[ติดตั้ง](#ติดตั้ง) · [ทำอะไรได้](#ทำอะไรได้) · [ทำงานยังไง](#ทำงานยังไง) · [คู่มือฉบับเต็ม](docs/guide.th.md) · [English](README.md)

</div>

![Claude Code กับ Codex ในสอง terminal Claude ถาม session ของ Codex ที่เปิดอยู่ว่า API ต้องการอะไร Codex ตอบ แล้ว Claude เขียนฟอร์มต่อจากคำตอบนั้น](docs/demo.gif)

<p align="center"><sub>Claude Code และ Codex ตัวจริง คำตอบของโมเดลเขียนไว้ล่วงหน้า และตัดช่วงรอให้สั้นลง</sub></p>

คุณเปิด Claude Code ไว้หน้าต่างหนึ่ง Codex อีกหน้าต่างหนึ่ง แล้วคอยก็อปข้อความข้ามไปมาเอง Interline ทำส่วนนั้นให้ มันทำงานอยู่ข้างๆ ในเครื่องคุณ หา session ที่เปิดอยู่ แล้วให้ตัวหนึ่งถามอีกตัวและรับคำตอบกลับมาได้

ไม่มี agent ตัวใหม่ให้หัดใช้ และไม่ต้องย้ายอะไร คุณยังใช้ CLI ตัวจริง บัญชีเดิม และแอพเดิมที่ใช้อยู่

## ติดตั้ง

**Mac หรือ Linux** วางใน Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/jukkraputp/interline/main/install.sh | sh
```

**Windows 10 หรือ 11** ลง [Git](https://git-scm.com/downloads/win) ก่อนถ้ายังไม่มี แล้ววางใน PowerShell:

```powershell
irm https://raw.githubusercontent.com/jukkraputp/interline/main/install.ps1 | iex
```

ต้องมี [Claude Code](https://code.claude.com/docs/en/setup) หรือ [Codex](https://github.com/openai/codex) มีทั้งคู่ยิ่งดี สคริปต์ทั้งสองไม่ขอสิทธิ์ผู้ดูแลระบบ และสั้นพอให้อ่านก่อนได้: [install.sh](install.sh), [install.ps1](install.ps1) บน Linux จะ build จากโค้ด ใช้เวลาไม่กี่นาที

จากนั้นทำครั้งเดียว:

1. เปิด Interline ไปที่ **Settings > Accounts** (ถ้าเปลี่ยนเป็นภาษาไทยแล้ว คือ ตั้งค่า > บัญชี)
2. กด **Install bridge** ของ Claude และของ Codex
3. เปิด session ใหม่ ใน Interline หรือที่ไหนก็ได้ แล้วเปิด Interline ทิ้งไว้

## ทำอะไรได้

พิมพ์บอก session ไหนก็ได้ ด้วยคำพูดของคุณเอง

**ถาม session ที่เปิดอยู่แล้ว**

> ถาม session ของ Codex ว่า API คืนเงินต้องการอะไรบ้าง แล้วทำฟอร์มให้เลย

**ขอความเห็นจากอีกโมเดล**

> ให้ Codex ตรวจทุกอย่างที่แก้ก่อน commit

**แบ่งงานออกไป**

> ให้ Claude เขียน test ของโมดูลนี้ แล้วตรวจงานมันด้วย

และถ้าอยากใช้หน้าของ Interline เอง:

- เห็นทุก session เป็นเส้น: ใครทำงานอยู่ ใครช่วยใคร ใครรอคุณ
- เปิด อนุญาต ตอบ และหยุด session ของ Claude Code, Codex และ Antigravity ของ Google ได้ในที่เดียว
- แยกหลายบัญชี และเห็นโควตาที่เหลือของแต่ละบัญชี
- เอา session เข้า [channel ของ Discord](docs/guide.th.md#ใน-channel-ของ-discord) หรือ[แชร์ให้เพื่อนร่วมทีม](docs/guide.th.md#ทำงานร่วมกับคนอื่น)
- ถามโมเดลที่มีแค่ API key เช่น DeepSeek เป็น[ผู้ช่วย](docs/guide.th.md#ผู้ช่วยแบบ-api)
- ใช้[โมเดลในเครื่อง](docs/guide.th.md#โมเดลในเครื่อง)ผ่าน Ollama หรือ LM Studio
- เขียน [playbook](docs/guide.th.md#playbook) ว่า agent ตัวไหนวางแผน เขียน และตรวจ

![หน้าแรกของ Interline แต่ละ session เป็นเส้นจนถึงตอนนี้ และแยกไปหาผู้ช่วย Codex แล้วกลับมา](docs/overview.th.png)

## ทำงานยังไง

```mermaid
flowchart LR
  A["Claude Code<br>terminal, VS Code, แอพ"] -- ถาม --> I(("Interline"))
  I -- ข้อความ --> B["Codex<br>terminal, แอพ"]
  B -- คำตอบ --> I
  I -- คำตอบ --> A
```

Interline ติดเครื่องมือไม่กี่ตัวให้ทั้งสอง CLI ผ่าน MCP `sessions` หาว่ามีอะไรเปิดอยู่ ส่วน `ask` ส่งข้อความไปหา หรือเปิดผู้ช่วยตัวใหม่ ข้อความเข้าไปตามช่องทางของ CLI นั้นเอง อีกฝั่งจึงอ่านระหว่างสองขั้นของงาน หรือทันทีที่ว่าง

ทั้งหมดเป็นโปรแกรม Rust ตัวเดียว ไม่มีเซิร์ฟเวอร์อยู่เบื้องหลัง ตัวมันเองใช้หน่วยความจำราว 5 MB

## ก่อนจะไว้ใจ

- **ข้อความไม่ใช่การอนุญาตจากคุณ** session ที่ได้รับจะรู้ว่ามาจาก agent อีกตัว จะทำอะไรต่อขึ้นกับโหมดสิทธิ์ที่คุณตั้งไว้ ถ้าเป็นโหมด auto มันอาจทำเลยโดยไม่ถาม
- **ผู้ช่วยเริ่มแบบอ่านอย่างเดียว** และไม่มีเน็ต เว้นแต่คุณบอกให้แก้ไฟล์ได้
- **การล็อกอินอยู่กับ CLI** Interline ไม่เก็บและไม่แสดงคีย์หรือ token ของบัญชี AI และไม่สลับบัญชีเองเมื่อโควตาหมด
- **ไม่ส่งอะไรมาหาเรา** ไม่มีการเก็บสถิติการใช้งาน Interline ถาม GitHub วันละครั้งว่ามีเวอร์ชันใหม่ไหม ซึ่งปิดได้ ส่วนการแชร์และ Discord ปิดอยู่จนกว่าคุณจะเปิด

[สิ่งที่เก็บไว้ในเครื่องคุณ](docs/guide.th.md#สิ่งที่เก็บไว้ในเครื่องคุณ)

## สถานะ

ยังใหม่ และเปลี่ยนบ่อย ชุดทดสอบใช้ Claude Code และ Codex ตัวจริงกับคำตอบที่เขียนไว้ล่วงหน้า บน Linux และ macOS บน Windows ยังทดสอบน้อยกว่า และ session ของ Claude Code ที่เปิดในแอพอื่นอ่านได้แต่ส่งข้อความเข้าไปไม่ได้ ส่วนรีโมตกับ Antigravity ยังแทบไม่ได้ลองกับบัญชีจริง ถ้าเจออะไรพัง [เปิด issue](https://github.com/jukkraputp/interline/issues/new/choose) พร้อมเวอร์ชันของทั้งสอง CLI จะช่วยได้มาก

## คำถามที่พบบ่อย

**ใช้โควตามากขึ้นไหม** ทุกข้อความนับเป็นหนึ่งรอบของ session ที่ตอบ และใช้โควตาของบัญชีนั้น

**ต้องทำงานในหน้าของ Interline ไหม** ไม่ต้อง เปิดทิ้งไว้เฉยๆ แล้วทำงานใน terminal, editor หรือแอพเดิมได้

**ทำไมชื่อนี้** สายการบินที่มีข้อตกลง interline ให้คุณบินต่อกับอีกสายได้ด้วยตั๋วใบเดียว

## ช่วยกันทำ

เล่าให้ฟังได้ที่ [Discussions](https://github.com/jukkraputp/interline/discussions) ว่าเอาไปใช้ทำอะไร หรือดู[วิธี build และทดสอบ](CONTRIBUTING.md) ถ้า Interline ช่วยให้ไม่ต้องก็อปข้อความไปมา กดดาวให้คนอื่นหาเจอง่ายขึ้นได้

[MIT](LICENSE) โปรเจกต์ส่วนตัว ไม่เกี่ยวข้องกับ Anthropic, OpenAI หรือ Google
