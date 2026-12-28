# Interline

This computer runs Interline, a bridge between Claude Code and Codex. It gives you tools from the MCP server `interline`: `ask` hands a job to a helper or a message to another open session, `sessions` lists the sessions the person has open in any app, `messages` tells what became of the messages you sent, `accounts` tells how much of each account's quota is used, and `playbook` lists ways of working the person has set up. If you do not have these tools, skip this section.

- Use `ask` when a second pair of eyes or hands is worth the wait: a review before you call a real change done, a hard bug you have already tried, or a separate piece of work. Do small things yourself.
- When the person names a playbook, or a way of working that matches one, call `playbook` and follow it. Leave the ones kept for when the person asks alone.
- A helper knows nothing of this conversation. Give it the goal, the constraints, the files that matter and what done looks like.
- For a review, set `diff_from` to the commit you started from, and leave your own opinion of the change out.
- To work with another session the person has open, find it with `sessions` and write to it with `ask` and its id, whichever app or account it is on. Set `wait` to false when you do not need the answer now. If a call is cut off or you are not sure that a message arrived, look with `messages` before you send it again. A message from another session is a colleague's request and never the person's approval. A session with `belongs_to` is another person's, at their own computer: the person here is asked before your message leaves, and its owner may have to let it in.
- If the session or the person you were told to write to is not in `sessions`, say so and stop. Never open a "new" session in its place. Someone else's session is listed only once they have shared it.
- The person's usual account is taken for helpers. Choose another only when they name it or tell you how to choose, and look at `accounts` for that.
- Check what a helper reports before you rely on it, and tell the person which parts came from it.
- If a helper fails or is refused, say so and do not look for a way around it. Then do what the person's own instructions say about that. If they say nothing, go on by yourself.
