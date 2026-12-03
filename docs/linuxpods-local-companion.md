# LinuxPods as an optional local device companion (#515)

Status: design only. Nothing is built; no code depends on this.

## Decision
A local companion is **optional**, never required. Osborn works unchanged without it. AirPods are paired to the user's own machine, so a remote agent (cloud sandbox, Fly machine) must never reach them directly: the browser or app client on that machine is the only bridge.

## Boundary
```
LinuxPods (local, user's machine)  ->  local client page/app  ->  data channel  ->  agent
```
- The client reads LinuxPods through its own local interface (to be confirmed against the LinuxPods repo before building; if it has no stable API, the adapter below wraps whatever it does expose, such as BlueZ over D-Bus).
- The client forwards only the fields below over the existing LiveKit data channel (`user-input` topic, a new `device_state` message). The agent never opens a connection to the user's machine.
- A stable internal adapter type keeps LinuxPods swappable:

```ts
type DeviceState = {
  connected: boolean
  battery?: { left?: number; right?: number; case?: number } // 0-100
  playback?: 'playing' | 'paused' | 'idle'
  route?: 'airpods' | 'other' | 'unknown' // current audio output class
  at: number // ms epoch, set by the client
}
```
Nothing else (device addresses, names, other paired devices) leaves the machine.

## Uses, in order of value
1. **Status in the session**: the chat's Activity row shows connection and battery; the agent may be told once per change as a `[SYSTEM note]` (not on every poll).
2. **Low battery or disconnect mid-session**: the client shows a system line; the agent is told so it can say "your AirPods dropped" instead of talking to nobody. Debounced: one note per transition, none within 60 s of the last.
3. **Notification routing**: when a delegated result is ready (work ledger, `OSBORN_WORK_LEDGER`) and the route is `airpods`, the existing quiet-gap surfacing already speaks it; no new path. When disconnected, it falls to the phone notice (`notifyPhone`).
4. **Local actions** (mute, pause media, route): client-side only, behind a user-initiated button or an explicit voice command the client handles; the agent has no tool for them. Not in the first version.

## Privacy and consent
- Off by default; a Settings toggle ("Share headset status with Osborn") enables it, stored in the client, not in `~/.osborn/config.yaml`.
- State is held in memory for the session, never written to the JSONL, session store or recall.
- Not sent to any model except as the single-line transition note above.
- Disabling stops the adapter and sends `device_state` with `enabled: false`; the agent forgets the last state.

## Fallbacks
| Condition | Behaviour |
|---|---|
| LinuxPods not installed or adapter fails | Feature hidden; no error to the agent |
| Bluetooth off or AirPods absent | `connected: false`; one note, then silence |
| Client offline | The agent keeps the last state for 2 minutes, then treats it as unknown |
| Agent or server unavailable | Client keeps polling locally and resends the latest state on reconnect |

## Not in scope
Controlling arbitrary Bluetooth devices, any remote-to-local control path, replacing LinuxPods' own UI, non-Linux platforms (macOS and Windows expose AirPods state differently; a later adapter can fill `DeviceState`).

## Tests to write with the build
Adapter unit tests with a fake source: connect, disconnect, low battery (20% threshold, one note per crossing), unavailable adapter, stale state expiry, disabled toggle sends nothing, notification routing chooses phone when `connected` is false.

## Open questions for the owner
- Does LinuxPods expose a stable CLI or D-Bus interface? (Checked only from the issue text; the repo was not read in this run.)
- Is a Linux-only first version worth building before the mobile app can report headset state, which covers more users?
