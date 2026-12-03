# Ghost Line

## Try it online

Live demo: https://ghost-line.onrender.com

- The first load can take up to a minute. The free server sleeps when idle.
- The demo resets when the server sleeps or restarts, because it uses temporary storage. Real use is on a local laptop, see [Run on a LAN](#run-on-a-lan).
- To try the Manager features, enter the Handle `Manager`. Open a second browser or a private window with another Handle, for example `Ana`, to act as an Engineer. Post a task, ASSIGN it, then RESOLVE it as the Owner.

Ghost Line is a text-mode incident board for a local network. When a site loses its internet uplink but local Wi-Fi still works, one laptop runs Ghost Line and everyone else opens it in a browser. People post updates to a shared, live timeline and can mark an update as a task.

It needs no internet. The server serves every page, script and style itself, and the browser loads no CDN, web font or analytics.

Ghost Line covers posting updates, the live timeline, catch-up after a refresh or dropped connection, persistence across restarts, and a task board where a person can claim a task and resolve it with a closing note.

## Requirements

Node.js 22 or newer (the `engines` field in `package.json`).

## Run on a LAN

```
npm install
npm start
```

`npm start` rebuilds the project every time, then starts the server. It listens on `0.0.0.0:3000`, so other devices on the network can connect.

The console prints the data file path and the addresses to use, for example:

```
Ghost Line is running. Data file: data/ghost-line.jsonl
  http://localhost:3000
  http://192.168.1.20:3000
```

- On the laptop, open `http://localhost:3000`.
- Everyone else opens the LAN URL (`http://<ip>:3000`) in a browser on the same network.
- One LAN URL prints for each non-loopback IPv4 address of the laptop. If several print, use the one on the same network as the other devices.
- On Windows, the firewall may ask whether to allow Node.js. Allow it on private networks, or other devices cannot connect.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on. An integer from 0 to 65535. Port 0 asks the operating system for a free port. Any other value stops startup with an error. |
| `GHOST_LINE_DATA_FILE` | `data/ghost-line.jsonl` | Path of the data file, relative to the working directory or absolute. |
| `GHOST_LINE_MANAGER` | unset | The Handle of the Manager, the one person who can ASSIGN Tasks. See [Manager](#manager). |

### Manager

`GHOST_LINE_MANAGER` names the Manager, for example `GHOST_LINE_MANAGER=Maria npm start`.

- When it is unset, there is no Manager and ASSIGN is disabled.
- When it is set to an empty value, or to a value that is not a valid Handle (empty after trimming, longer than 32 characters, or containing a control character), the server exits with an error that names the variable.
- Changing or removing it never prevents the server from loading existing `assign` entries from the data file. Replay does not look at the Manager.
- Only new assigns are checked against the current Manager. An assign already in the data file stays valid even if its author is no longer the Manager.

Examples:

```
# macOS, Linux
PORT=8080 GHOST_LINE_DATA_FILE=/var/lib/ghost-line/incident.jsonl npm start

# Windows PowerShell
$env:PORT = "8080"; $env:GHOST_LINE_DATA_FILE = "C:\ghost-line\incident.jsonl"; npm start
```

If the port is already in use, the server exits with an error that names the port. Stop the other program or set `PORT` to a free port.

## Data file

Every accepted update is appended to the data file as one line of JSON (JSON Lines, UTF-8), and flushed to disk before the server confirms it. The server creates the file and its folder if they are missing.

- If the last line is incomplete, for example after a crash or power loss, the server skips it, prints a warning with the line number and byte count, and removes those bytes before the next append. Every earlier entry is kept.
- If any earlier line is malformed, the server refuses to start, prints the line number and the reason, and leaves the file unchanged.

To back up, copy the data file, preferably while the server is stopped. To start a fresh incident, stop the server and move or delete the file.

## Deploy to a free web host

The same code runs on a free web host. No code changes are needed. Only environment variables differ.

- Build command: `npm install`
- Start command: `npm start`
- `PORT`: the host normally provides it. The server already binds `0.0.0.0`.
- `GHOST_LINE_DATA_FILE`: if the host offers a persistent disk, set this to a path on that disk.

Check your host's documentation for where to enter these settings.

Things to know about free hosts:

- **Persistence may not survive a redeploy or restart.** Free hosts often use an ephemeral disk, so the data file, and with it the timeline, can be lost when the service is redeployed, restarted or put to sleep. The staff laptop with a local disk is the reference case for durability. Treat a free-host deployment as a demo.
- Free hosts may put idle services to sleep. The first request after a pause can be slow, and the timeline may restart empty if the disk was wiped.
- Live updates use Server-Sent Events. The server sends `X-Accel-Buffering: no` so proxies do not buffer the stream. If updates arrive late or in bursts, check that the host's proxy does not buffer responses.

## Tests

```
npm test
```

This builds the project and runs the unit and property-based tests.

## Trust model
Ghost Line assumes a trusted local network (a Trusted_LAN: the people who can reach the laptop are the people you work with). It has no authentication, so every device that can reach it is allowed to post, claim and resolve.
- The Manager is a self-entered Handle that Ghost Line does not verify. Any person who enters the Manager_Handle can ASSIGN Tasks. This follows the Trusted_LAN assumption: there is no authentication.
- The server accepts every post, claim and resolve from any device that can reach it. There is no login, password or token.
- Any person who enters a Handle is treated as that Handle. Names are not verified. Two people who type the same Handle, ignoring letter case and surrounding spaces, are the same person to the board.
- The page shows a notice saying the same thing.
- If you deploy Ghost Line on a public free web host, anyone who opens the URL can post, claim and resolve under any Handle.

Non-goals: authentication and per-person authorization. Ghost Line does not check who a person is and does not limit what a given person may do, beyond the rule that only the Owner of a claimed task can resolve it, which compares typed Handles and is not a security control.

## Known limitations / future work

- **No erase.** The timeline is an append-only log by design. A correction is a new post.
- **No task cancel.** A task ends only by being resolved.
- **Free-text assignee.** The Manager types the Assignee's name, so a typo creates a new name.
- **No authentication** beyond a trusted LAN. See the trust model above.
- **No export yet.** A future version could export the timeline to an ITSM ticket after recovery.

## License

MIT. See [LICENSE](LICENSE).

