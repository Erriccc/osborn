---
name: reach-me
description: Text the user on their own WhatsApp or ring their phone when they are not in the room (a task finished, an approval is waiting) or when they ask to be messaged or called. Use only for the user themself, never for anyone else.
---

# Skill: Reach the user

Two tools on the main conversation reach the user outside the room. Neither takes a recipient: they go to the user's own verified number.

## WhatsApp: `mcp__reach__send_whatsapp_message`

Call it with `text`: one or two plain sentences, in your own voice ("The deploy check finished: all green."). Do not paste secrets, file contents or long results; say where the result is.

- Meta lets a free-form text through only within 24 hours of the user's last WhatsApp message. Past that the tool sends an approved template with the same text, when one is set up. If it answers that the window is closed, tell the user in the room, or ring them if it is urgent.
- At most 20 a hour. Do not text for something they already know.

## Phone: `mcp__reach__place_phone_call`

Rings the user's verified phone and joins the call. Use it only when they asked to be called or something needs them now. It refuses without the user's consent for calls, a verified number, or inside 10 minutes of the last call.

## Answer

After a tool answers, say what happened in one short line ("Texted you." or "Not sent: <why>"). A sub-agent cannot use these tools; report to the main agent instead.
