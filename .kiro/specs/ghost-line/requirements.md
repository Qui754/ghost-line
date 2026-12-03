# Requirements Document

## Introduction

Ghost Line is a text-mode incident board, inspired by 1980s dial-up bulletin boards, that keeps working when a site loses its internet connection. A venue or datacenter loses its internet uplink. Teams and Slack go quiet, but local Wi-Fi still works. One staff laptop runs Ghost Line. Everyone else opens `http://<laptop-ip>:3000` in a browser on the same local network and coordinates there.

Ghost Line offers exactly three actions:

1. POST an update to the incident Timeline (for example "Floor 3 connectivity down").
2. CLAIM a Task, so that everyone sees who owns the Task.
3. RESOLVE a Task with a Closing_Note.

Technical constraints: Node.js LTS and TypeScript, one small server, no database server, Server-Sent Events for live updates, plain HTML, CSS and TypeScript in the browser with no framework. The server listens on 0.0.0.0 so that other devices on the LAN can connect. The same application also deploys to a free web host so that hackathon judges can try the board online. The look is green-on-black terminal style, monospace, and readable on a phone.

### Milestones

This specification has two milestones. Requirement headings carry the milestone tag so that the grouping is visible in the requirement titles.

- **Milestone 1 (Requirements 1 to 10)**: POST an Update, the live Timeline across two or more devices, Catch_Up, persistence across restart, offline-only assets, LAN and free-host deployment, and the terminal look. Milestone 1 also stores and displays the optional Task flag on a posted Update, so that Milestone 2 adds only CLAIM and RESOLVE.
- **Milestone 2 (Requirements 11 to 20)**: Handle identity, CLAIM, RESOLVE, Task_State, the Task board user interface, the trusted-LAN statement, and the "a task never has two owners" property test.

Milestone 2 is implemented only after Milestone 1 is complete. The tasks derived from this document are ordered with all Milestone 1 tasks first and all Milestone 2 tasks after them.

### Decisions

- A Task is created by posting an Update with the Task flag set. Only Updates with the Task flag set can be claimed or resolved.
- A person's identity is the self-entered Handle, remembered in the browser. Ownership checks compare Handles by Handle_Key (trimmed, whitespace-collapsed, Unicode NFC-normalized, case-insensitive).
- Ghost Line assumes a trusted LAN and has no authentication.
- A claim and a resolve are Updates. Each receives a Sequence_Number, is appended to the same Timeline and Data_File, is delivered over SSE, and is caught up exactly like a post.
- A rejected request (post, claim or resolve) never consumes a Sequence_Number, so the Sequence_Number series has no gaps.
- The Data_File is append-only JSON Lines. A partial final entry left by a crash is skipped with a warning. A malformed earlier entry stops startup.

### Assumptions

- The author Handle is typed by the person. Ghost Line does not verify the Handle.
- The Update text is at most 500 characters. The Handle is at most 32 characters. The Closing_Note is at most 280 characters. Lengths are counted in Unicode code points after trimming.
- A free web host may wipe local disk on restart or redeploy, so persistence there may not last. The staff laptop is the reference case for persistence.
- The default Data_File path is `data/ghost-line.jsonl` relative to the working directory. The environment variable `GHOST_LINE_DATA_FILE` overrides the path.
- The browser holds the Timeline and Last_Seen_Number in memory only. A page refresh starts Catch_Up from Sequence_Number 0, and an automatic reconnect without a refresh continues from the Last_Seen_Number.
- The expected load is at most 20 concurrently connected browsers on one LAN.

## Glossary

- **Ghost_Line_Server**: The single Node.js and TypeScript process that serves the web assets, accepts actions, owns the Timeline, writes the Data_File and streams events over SSE.
- **Browser_Client**: The plain HTML, CSS and TypeScript page that runs in a participant's web browser.
- **Timeline**: The ordered list of all accepted Updates, ordered by Sequence_Number ascending.
- **Update**: One accepted Timeline item. Every Update has a Sequence_Number, a Kind, a Handle, and a timestamp.
- **Kind**: The type of an Update. One of `post`, `claim` or `resolve`.
- **Post_Update**: An Update of Kind `post`. A Post_Update has text and a Task flag.
- **Claim_Update**: An Update of Kind `claim`. A Claim_Update has a target Task_Id.
- **Resolve_Update**: An Update of Kind `resolve`. A Resolve_Update has a target Task_Id and a Closing_Note.
- **Sequence_Number**: A positive integer assigned by the Ghost_Line_Server to each accepted Update. The first Update receives 1 and each later Update receives the previous number plus 1.
- **Last_Seen_Number**: The highest Sequence_Number that a Browser_Client has received without a gap, or 0 when none has been received.
- **Catch_Up**: The delivery of every Update with a Sequence_Number greater than the Last_Seen_Number, in ascending order.
- **Task**: A Post_Update whose Task flag is true.
- **Task_Id**: The Sequence_Number of the Post_Update that created the Task.
- **Task_State**: One of `open`, `claimed` or `resolved`, derived from the Timeline. A Task is `open` when the Timeline holds no Claim_Update for the Task. A Task is `claimed` when the Timeline holds an accepted Claim_Update and no accepted Resolve_Update for the Task. A Task is `resolved` when the Timeline holds an accepted Resolve_Update for the Task.
- **Owner**: The Handle of the accepted Claim_Update of a claimed or resolved Task.
- **Handle**: The self-entered name, 1 to 32 characters after trimming, that identifies a person in an Update. The Handle is stored and displayed as typed after trimming and whitespace collapsing.
- **Handle_Key**: The comparison form of a Handle. The Handle_Key is the Handle after trimming leading and trailing whitespace, collapsing each run of internal whitespace to a single space, applying Unicode NFC normalization, and converting to lower case. Two Handles denote the same person when the Handle_Keys are equal.
- **Claim**: The action that assigns an open Task to the claiming Handle.
- **Resolve**: The action that closes a claimed Task with a Closing_Note.
- **Closing_Note**: The required text, 1 to 280 characters after trimming, that explains how a Task was resolved.
- **Data_File**: The local file in which the Ghost_Line_Server stores every accepted Update as an append-only sequence of Entries.
- **Entry**: One line of the Data_File. An Entry is one JSON object that represents one Update, serialized on a single line and terminated by a newline character (JSON Lines, UTF-8).
- **Incomplete_Tail**: The final line of the Data_File when that line lacks a terminating newline character or cannot be parsed as JSON text. An Incomplete_Tail is the residue of a write that did not finish.
- **Malformed_Entry**: A line of the Data_File that is not an Incomplete_Tail and either cannot be parsed as JSON, fails Entry validation, breaks the consecutive Sequence_Number series, or violates the Claim and Resolve rules during replay.
- **Data_File_Serializer**: The component that converts an Update into an Entry (the pretty printer).
- **Data_File_Parser**: The component that converts the Data_File text into a list of Updates.
- **SSE**: Server-Sent Events, the one-way HTTP event stream from the Ghost_Line_Server to a Browser_Client.
- **Keep_Alive_Message**: An SSE comment line that the Ghost_Line_Server sends on an idle stream.
- **Connection_Indicator**: The on-screen text that shows `connected` or `reconnecting`.
- **LAN**: The local network, including local Wi-Fi, that stays available when the internet uplink is lost.
- **External_Resource**: Any asset or service located outside the Ghost_Line_Server origin, including CDNs, web fonts, analytics and external APIs.
- **Trusted_LAN**: The deployment assumption that every device that can reach the Ghost_Line_Server is allowed to act as any Handle.
- **Milestone_1**: Requirements 1 to 10.
- **Milestone_2**: Requirements 11 to 20.

## Requirements

### Requirement 1: [Milestone 1] Post an Update

**User Story:** As a staff member, I want to post an update to the incident timeline, so that everyone on the LAN sees what is happening.

#### Acceptance Criteria

1. WHEN a Browser_Client submits a Handle and update text that pass validation, THE Ghost_Line_Server SHALL append a Post_Update to the Timeline and return the assigned Sequence_Number.
2. WHERE the Browser_Client submits the Task flag set to true, THE Ghost_Line_Server SHALL store the Task flag with the Post_Update in the Timeline and in the Data_File.
3. WHEN a Browser_Client submits a post without a Task flag, THE Ghost_Line_Server SHALL store the Task flag as false.
4. IF the update text is empty after trimming or longer than 500 characters, THEN THE Ghost_Line_Server SHALL reject the post with an error message that states the 500-character limit.
5. IF the Handle is empty after trimming, longer than 32 characters, or contains a control character, THEN THE Ghost_Line_Server SHALL reject the post with an error message that states the Handle rules.
6. IF the Task flag is present with a value other than true or false, THEN THE Ghost_Line_Server SHALL reject the post with an error message that names the Task flag.
7. IF the request body is not valid JSON or is larger than 4096 bytes, THEN THE Ghost_Line_Server SHALL reject the post with an error message that states the cause.
8. IF the Ghost_Line_Server rejects a post, THEN THE Ghost_Line_Server SHALL leave the Timeline and the Data_File unchanged and send no SSE event.
9. THE Browser_Client SHALL display each Update with its Sequence_Number, Handle, timestamp and text.
10. WHERE an Update is a Task, THE Browser_Client SHALL display a `[TASK]` marker and the Task_State `open` on the Update line.
11. WHEN the Ghost_Line_Server accepts a post, THE Browser_Client SHALL clear the text field and keep the Handle field.
12. IF the Ghost_Line_Server rejects a post, THEN THE Browser_Client SHALL display the error message and keep the typed text.

### Requirement 2: [Milestone 1] Server-Assigned Sequence Numbers

**User Story:** As a staff member, I want every update numbered by the server, so that the timeline has one agreed order.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL assign the Sequence_Number 1 to the first Update of an empty Timeline.
2. THE Ghost_Line_Server SHALL assign to each later Update a Sequence_Number equal to the previous Sequence_Number plus 1.
3. WHEN several posts arrive concurrently, THE Ghost_Line_Server SHALL assign each post a distinct Sequence_Number so that the Timeline contains consecutive numbers with no gap and no duplicate.
4. IF the Ghost_Line_Server rejects a request, THEN THE Ghost_Line_Server SHALL leave the next Sequence_Number unchanged.
5. THE Ghost_Line_Server SHALL keep the Sequence_Number of an accepted Update unchanged for the lifetime of the Data_File.
6. WHEN one Browser_Client submits a second post after receiving the response to a first post, THE Ghost_Line_Server SHALL assign the second post a higher Sequence_Number than the first post.
7. THE Ghost_Line_Server SHALL ignore any Sequence_Number supplied by a Browser_Client.

### Requirement 3: [Milestone 1] Live Delivery Over SSE

**User Story:** As a participant, I want new updates to appear in my browser without reloading, so that I always see the current situation.

#### Acceptance Criteria

1. WHEN a Browser_Client loads the page, THE Browser_Client SHALL open one SSE stream to the Ghost_Line_Server.
2. WHEN the Ghost_Line_Server appends an Update, THE Ghost_Line_Server SHALL deliver the Update to every open SSE stream within 2 seconds.
3. THE Ghost_Line_Server SHALL include the Sequence_Number in every delivered Update.
4. WHEN the Browser_Client receives an Update, THE Browser_Client SHALL insert the Update into the displayed Timeline in Sequence_Number order without a page reload.
5. WHILE an SSE stream is open and no Update is being delivered, THE Ghost_Line_Server SHALL send a Keep_Alive_Message at an interval of 15 seconds or less.
6. IF the Browser_Client receives an Update whose Sequence_Number is already displayed, THEN THE Browser_Client SHALL discard the duplicate.
7. IF the Browser_Client receives an Update whose Sequence_Number is greater than the Last_Seen_Number plus 1, THEN THE Browser_Client SHALL request Catch_Up from the Last_Seen_Number.
8. WHEN an SSE stream closes, THE Ghost_Line_Server SHALL release the resources of that stream.

### Requirement 4: [Milestone 1] Catch-Up and Connection Status

**User Story:** As a participant, I want my browser to catch up after a refresh or a dropped connection, so that I never miss an update.

#### Acceptance Criteria

1. WHEN a Browser_Client opens an SSE stream with a Last_Seen_Number, THE Ghost_Line_Server SHALL deliver every Update with a Sequence_Number greater than the Last_Seen_Number, in ascending order, before any later live Update.
2. WHEN the page loads, THE Browser_Client SHALL request Catch_Up from the Last_Seen_Number 0.
3. WHEN an SSE stream reconnects without a page refresh, THE Browser_Client SHALL request Catch_Up from the Last_Seen_Number held in memory.
4. WHILE a Catch_Up is in progress and a new Update is appended, THE Ghost_Line_Server SHALL deliver each Sequence_Number to the Browser_Client exactly once and in ascending order.
5. IF the Last_Seen_Number sent by a Browser_Client is greater than the highest Sequence_Number in the Timeline, THEN THE Ghost_Line_Server SHALL instruct the Browser_Client to discard the displayed Timeline and request Catch_Up from 0.
6. WHILE the SSE stream is open, THE Connection_Indicator SHALL display `connected`.
7. WHEN the SSE stream closes or fails, THE Connection_Indicator SHALL display `reconnecting` within 2 seconds.
8. WHEN the SSE stream closes or fails, THE Browser_Client SHALL attempt to reconnect automatically at intervals of 5 seconds or less until the stream opens.

### Requirement 5: [Milestone 1] Persistence Across Restart

**User Story:** As a staff member, I want the timeline to survive a server restart, so that a laptop reboot does not erase the incident record.

#### Acceptance Criteria

1. WHEN the Ghost_Line_Server accepts an Update, THE Ghost_Line_Server SHALL append the Entry to the Data_File and flush the Entry to storage before the Ghost_Line_Server acknowledges the Update to the Browser_Client and before the Ghost_Line_Server delivers the Update over SSE.
2. IF the append or flush to the Data_File fails, THEN THE Ghost_Line_Server SHALL respond with an error message, leave the Timeline unchanged, send no SSE event and leave the next Sequence_Number unchanged.
3. WHEN the Ghost_Line_Server starts and the Data_File contains only complete valid Entries, THE Ghost_Line_Server SHALL load every Entry so that the Timeline equals the Timeline before the restart, including every Sequence_Number.
4. WHEN the Ghost_Line_Server starts after loading N Updates, THE Ghost_Line_Server SHALL assign the Sequence_Number N plus 1 to the next accepted Update.
5. IF the Data_File does not exist at startup, THEN THE Ghost_Line_Server SHALL create the Data_File and start with an empty Timeline.
6. THE Ghost_Line_Server SHALL read the Data_File path from the environment variable `GHOST_LINE_DATA_FILE` and use `data/ghost-line.jsonl` when the variable is not set.
7. THE Ghost_Line_Server SHALL write to the Data_File only by appending Entries, apart from the removal of an Incomplete_Tail defined in criterion 9.
8. WHEN several Updates are accepted concurrently, THE Ghost_Line_Server SHALL append their Entries one at a time in ascending Sequence_Number order.
9. IF only the final line of the Data_File is an Incomplete_Tail, THEN THE Ghost_Line_Server SHALL skip the Incomplete_Tail, log a warning that states the line number and byte count of the skipped tail, and start normally with every preceding complete Entry.
10. WHEN the Ghost_Line_Server skips an Incomplete_Tail, THE Ghost_Line_Server SHALL treat the skipped Entry as never acknowledged, never delivered and not part of the Timeline.
11. WHEN the Ghost_Line_Server skips an Incomplete_Tail, THE Ghost_Line_Server SHALL remove only the bytes after the last complete Entry before the first append, so that the next Entry starts on its own line and no byte of any earlier complete Entry changes.
12. WHEN the Ghost_Line_Server skips an Incomplete_Tail, THE Ghost_Line_Server SHALL assign the next Update the Sequence_Number that follows the last complete Entry.
13. IF any Entry before the final line is a Malformed_Entry, THEN THE Ghost_Line_Server SHALL exit with a non-zero status and print an error message that states the line number and the reason.
14. IF the Ghost_Line_Server exits because of a Malformed_Entry, THEN THE Ghost_Line_Server SHALL leave the Data_File byte-for-byte unchanged.
15. IF the final line of the Data_File ends with a newline character, parses as JSON and fails Entry validation, THEN THE Ghost_Line_Server SHALL treat the final line as a Malformed_Entry and apply criteria 13 and 14.

### Requirement 6: [Milestone 1] Data File Serialization and Round Trip

**User Story:** As a developer, I want a precisely defined file format with a parser and a serializer, so that stored incidents are read back exactly as written.

#### Acceptance Criteria

1. THE Data_File_Serializer SHALL write each Update as one Entry: a single-line JSON object encoded in UTF-8 and terminated by exactly one newline character, with no newline character inside the Entry.
2. THE Data_File_Serializer SHALL write for a Post_Update the fields `seq`, `kind` with value `post`, `author`, `text`, `task` and `at`, where `at` is a UTC timestamp in ISO 8601 format.
3. THE Data_File_Serializer SHALL write for a Claim_Update the fields `seq`, `kind` with value `claim`, `author`, `target` and `at`.
4. THE Data_File_Serializer SHALL write for a Resolve_Update the fields `seq`, `kind` with value `resolve`, `author`, `target`, `note` and `at`.
5. THE Data_File_Parser SHALL convert Data_File text into a list of Updates in file order.
6. IF a line is a Malformed_Entry, THEN THE Data_File_Parser SHALL return an error that states the line number and the reason.
7. IF the final line is an Incomplete_Tail, THEN THE Data_File_Parser SHALL report the Incomplete_Tail separately from the complete Entries.
8. FOR ALL valid Updates, parsing the serialized Entry SHALL produce an Update equal to the original Update (round-trip property).
9. FOR ALL valid sequences of Updates, parsing the serialized Data_File text SHALL produce the original sequence, and serializing the parsed sequence SHALL produce text identical to the first serialization.
10. THE round-trip property SHALL hold for text and Handles that contain quotation marks, backslashes, newline characters, tab characters, non-ASCII characters, emoji, and the characters U+2028 and U+2029.

### Requirement 7: [Milestone 1] Property Test: Timeline Never Loses or Reorders Updates

**User Story:** As a developer, I want a property-based test of timeline integrity, so that the core rule "the timeline never loses or reorders updates" is verified over many generated scenarios.

#### Acceptance Criteria

1. THE test suite SHALL contain a fast-check property that submits generated valid and invalid posts from several simulated submitters concurrently and checks that the Timeline contains exactly the Sequence_Numbers 1 to N for the N accepted posts, with no loss, no duplicate and no gap.
2. THE fast-check property SHALL check that the Updates of each simulated submitter appear in the Timeline in the order in which that submitter received acknowledgments.
3. THE fast-check property SHALL check that, for every generated Last_Seen_Number k, Catch_Up delivers exactly the Updates k plus 1 to N in ascending order with content identical to the Timeline.
4. THE fast-check property SHALL check that a restart of the Ghost_Line_Server in the middle of a generated scenario yields a Timeline that equals the Timeline before the restart, and that the next accepted Update continues the Sequence_Number series.
5. THE test suite SHALL contain a fast-check property in which, for any generated valid sequence of Entries, truncating the Data_File at any byte offset strictly inside the last Entry causes startup to succeed with exactly the preceding complete Entries in order with their Sequence_Numbers intact, and causes the Ghost_Line_Server to log a warning.
6. THE truncation property SHALL check that subsequent posts after such a startup continue the Sequence_Number series with no gap and no duplicate, and that the Data_File text after those posts parses to the preceding complete Entries followed by the new Entries.
7. THE test suite SHALL contain a fast-check property in which, for any generated valid sequence of at least 2 Entries and any corruption that makes a non-last Entry a Malformed_Entry, startup fails with a non-zero status and an error message that states the line number, and the Data_File bytes remain identical to the bytes before startup.
8. THE test suite SHALL run each fast-check property in this requirement for at least 100 generated cases and report the shrunk counterexample on failure.

### Requirement 8: [Milestone 1] Offline-Only Assets

**User Story:** As a staff member, I want Ghost Line to work with no internet at all, so that the board stays usable during an uplink outage.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL serve every HTML, CSS, JavaScript and font asset that the Browser_Client needs from the Ghost_Line_Server origin.
2. THE Browser_Client SHALL load no External_Resource, including CDNs, web fonts, analytics and external APIs.
3. THE Browser_Client SHALL use a monospace font stack that relies on fonts installed on the device or on font files served by the Ghost_Line_Server.
4. THE test suite SHALL contain a test that requests every file the Ghost_Line_Server serves and verifies that no file references a URL with a scheme or a protocol-relative prefix that points outside the Ghost_Line_Server origin in `src`, `href`, `action`, `@import`, `url()`, `fetch` or `EventSource` references.
5. WHEN the host has no internet connection, THE Ghost_Line_Server SHALL start and serve the Browser_Client without error.

### Requirement 9: [Milestone 1] LAN Access, Startup and Free-Host Deployment

**User Story:** As a staff member, I want to start Ghost Line with one command and share an address, so that colleagues connect within minutes. As a hackathon judge, I want to try the same app online.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL listen on the address 0.0.0.0.
2. THE Ghost_Line_Server SHALL listen on port 3000 and use the port from the environment variable `PORT` when the variable is set.
3. WHEN the Ghost_Line_Server starts, THE Ghost_Line_Server SHALL print one URL of the form `http://<ip>:<port>` for each non-loopback IPv4 address of the host.
4. THE project SHALL start the Ghost_Line_Server with one command after installation of dependencies.
5. THE project SHALL deploy to a free web host from the same code, using only environment variables for host-specific settings.
6. THE project README SHALL state that persistence on a free web host may not survive a redeploy or restart, and that the staff laptop with local disk is the reference case.
7. IF the configured port is already in use, THEN THE Ghost_Line_Server SHALL exit with a non-zero status and an error message that names the port.

### Requirement 10: [Milestone 1] Terminal Look and Phone Usability

**User Story:** As a participant on a phone, I want a green-on-black terminal look that is easy to read and tap, so that I can use the board while standing on a data-center floor.

#### Acceptance Criteria

1. THE Browser_Client SHALL render all text in a monospace font on a black background with green foreground text.
2. THE Browser_Client SHALL use color pairs whose contrast ratio is at least 7:1.
3. THE Browser_Client SHALL use a base font size of at least 16 px.
4. THE Browser_Client SHALL render every interactive control with a touch target of at least 44 px by 44 px.
5. THE Browser_Client SHALL lay out without horizontal scrolling at a viewport width of 320 px.
6. THE Browser_Client SHALL use plain HTML, CSS and TypeScript compiled to JavaScript, with no UI framework.
7. THE Browser_Client SHALL show the Connection_Indicator in text, so that the status is readable without color perception.

### Requirement 11: [Milestone 2] Handle Identity

**User Story:** As a participant, I want to enter my name once and have the board remember it, so that my claims and resolutions carry my identity.

#### Acceptance Criteria

1. WHEN a person enters a Handle, THE Browser_Client SHALL store the Handle in browser local storage.
2. WHEN the page loads and a stored Handle exists, THE Browser_Client SHALL fill the Handle field with the stored Handle.
3. IF the Handle field is empty after trimming, THEN THE Browser_Client SHALL disable the post, claim and resolve controls and display a prompt to enter a Handle.
4. WHEN a person changes the Handle, THE Browser_Client SHALL use the new Handle for all later actions and store the new Handle.
5. THE Ghost_Line_Server SHALL compare Handles by Handle_Key for every ownership check.
6. THE Ghost_Line_Server SHALL store and display each Handle after trimming and whitespace collapsing, preserving the typed letter case.
7. WHEN two people enter Handles with equal Handle_Keys, THE Ghost_Line_Server SHALL treat the two people as the same person.

### Requirement 12: [Milestone 2] Claim a Task

**User Story:** As a staff member, I want to claim a task, so that everyone sees who owns the work.

#### Acceptance Criteria

1. WHEN a Browser_Client submits a claim with a Handle and the Task_Id of an open Task, THE Ghost_Line_Server SHALL append a Claim_Update to the Timeline with the next Sequence_Number, set the Owner of the Task to the submitted Handle, and return the assigned Sequence_Number.
2. WHEN the Ghost_Line_Server accepts a claim, THE Ghost_Line_Server SHALL change the Task_State of the Task from `open` to `claimed`.
3. WHEN the Ghost_Line_Server accepts a claim, THE Ghost_Line_Server SHALL deliver the Claim_Update to every open SSE stream within 2 seconds, so that every Browser_Client shows the Owner without a reload.
4. IF the Task_Id does not match any Update in the Timeline, THEN THE Ghost_Line_Server SHALL reject the claim with an error message that states the Task_Id is unknown.
5. IF the Task_Id matches an Update whose Task flag is false, THEN THE Ghost_Line_Server SHALL reject the claim with an error message that states the Update is not a Task.
6. IF the Task_Id matches a Task whose Task_State is `resolved`, THEN THE Ghost_Line_Server SHALL reject the claim with an error message that states the Task is already resolved.
7. IF the Handle fails the Handle rules of Requirement 1, THEN THE Ghost_Line_Server SHALL reject the claim with an error message that states the Handle rules.
8. IF the Ghost_Line_Server rejects a claim, THEN THE Ghost_Line_Server SHALL leave the Timeline and the Data_File unchanged, send no SSE event and leave the next Sequence_Number unchanged.

### Requirement 13: [Milestone 2] Single Owner and Concurrent Claims

**User Story:** As a staff member, I want exactly one owner per task even when two people claim at the same moment, so that nobody duplicates work.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL process every claim in the same serialized order as all other appends, so that the Sequence_Number order of Claim_Updates decides which claim wins.
2. THE Ghost_Line_Server SHALL accept at most one Claim_Update for each Task.
3. WHEN two or more claims for the same open Task arrive at the same moment, THE Ghost_Line_Server SHALL accept the claim that receives the lowest Sequence_Number and reject every other claim.
4. IF a claim targets a Task whose Task_State is `claimed`, THEN THE Ghost_Line_Server SHALL reject the claim with an error message of the form `already claimed by <Owner>`, naming the current Owner.
5. IF a claim from the current Owner targets the Task that the same Owner already holds, THEN THE Ghost_Line_Server SHALL reject the claim with the same message form and leave the Timeline unchanged.
6. IF the Ghost_Line_Server rejects a claim because the Task is already claimed, THEN THE Ghost_Line_Server SHALL leave the Owner of the Task unchanged, append no Update, write nothing to the Data_File, and leave the next Sequence_Number unchanged.
7. WHEN the Ghost_Line_Server rejects a claim because the Task is already claimed, THE Browser_Client SHALL display the error message that names the current Owner within 2 seconds of the claim submission, without a page reload.
8. WHILE a rejection message is displayed, THE Browser_Client SHALL keep the message visible until the person dismisses the message or submits another action.

### Requirement 14: [Milestone 2] Resolve a Task

**User Story:** As the owner of a task, I want to resolve the task with a closing note, so that everyone sees that the work is finished and how.

#### Acceptance Criteria

1. WHEN a Browser_Client submits a resolve with a Handle, the Task_Id of a claimed Task, and a valid Closing_Note, and the Handle_Key of the Handle equals the Handle_Key of the Owner, THE Ghost_Line_Server SHALL append a Resolve_Update to the Timeline with the next Sequence_Number and return the assigned Sequence_Number.
2. WHEN the Ghost_Line_Server accepts a resolve, THE Ghost_Line_Server SHALL change the Task_State of the Task from `claimed` to `resolved` and keep the Closing_Note with the Task.
3. WHEN the Ghost_Line_Server accepts a resolve, THE Ghost_Line_Server SHALL deliver the Resolve_Update to every open SSE stream within 2 seconds.
4. IF the Closing_Note is empty after trimming or longer than 280 characters, THEN THE Ghost_Line_Server SHALL reject the resolve with an error message that states the 280-character limit.
5. IF the Handle_Key of the submitting Handle differs from the Handle_Key of the Owner, THEN THE Ghost_Line_Server SHALL reject the resolve with an error message that names the Owner.
6. IF the Task_State of the target Task is `open`, THEN THE Ghost_Line_Server SHALL reject the resolve with an error message that states the Task is not claimed.
7. IF the Task_State of the target Task is `resolved`, THEN THE Ghost_Line_Server SHALL reject the resolve with an error message that states the Task is already resolved.
8. IF the Task_Id does not match any Update, or matches an Update whose Task flag is false, THEN THE Ghost_Line_Server SHALL reject the resolve with an error message that states the Task_Id is unknown or the Update is not a Task.
9. IF the Ghost_Line_Server rejects a resolve, THEN THE Ghost_Line_Server SHALL leave the Timeline and the Data_File unchanged, send no SSE event and leave the next Sequence_Number unchanged.
10. WHILE the Task_State of a Task is `resolved`, THE Ghost_Line_Server SHALL reject every later claim and resolve for the Task.

### Requirement 15: [Milestone 2] Task State Derived From the Timeline

**User Story:** As a participant, I want task state to be identical on every device and after every restart, so that I can trust what the board shows.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL derive the Task_State, the Owner and the Closing_Note of every Task from the Timeline alone.
2. THE Ghost_Line_Server SHALL store no Task_State separately from the Entries in the Data_File.
3. THE Ghost_Line_Server SHALL permit only the Task_State transitions `open` to `claimed` and `claimed` to `resolved`.
4. WHEN the Ghost_Line_Server restarts, THE Ghost_Line_Server SHALL reconstruct the Task_State, the Owner and the Closing_Note of every Task identically to the values before the restart by replaying the Data_File.
5. WHEN a Browser_Client completes Catch_Up to the Sequence_Number N, THE Browser_Client SHALL display for every Task the same Task_State, Owner and Closing_Note as the Ghost_Line_Server derives from the Timeline up to N.
6. IF an Entry in the Data_File would violate the Claim or Resolve rules during replay, including a second Claim_Update for one Task, a Claim_Update or Resolve_Update that targets a non-Task, a Resolve_Update whose Handle_Key differs from the Owner, or a Resolve_Update on an unclaimed Task, THEN THE Ghost_Line_Server SHALL treat the Entry as a Malformed_Entry.

### Requirement 16: [Milestone 2] Claim and Resolve Share the Update Pipeline

**User Story:** As a developer, I want claim and resolve to behave like every other update, so that sequence numbers, catch-up and persistence work the same way for all three actions.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL assign the Sequence_Number of each Claim_Update and Resolve_Update from the same series as every Post_Update.
2. WHEN the Ghost_Line_Server accepts a Claim_Update or Resolve_Update, THE Ghost_Line_Server SHALL append the Update to the same Timeline and the same Data_File as Post_Updates, with the write-and-flush-before-acknowledge behavior of Requirement 5.
3. WHEN the Ghost_Line_Server accepts a Claim_Update or Resolve_Update, THE Ghost_Line_Server SHALL deliver the Update over SSE with the same event structure as a Post_Update.
4. WHEN a Browser_Client performs Catch_Up, THE Ghost_Line_Server SHALL include Claim_Updates and Resolve_Updates in the ascending Sequence_Number order.
5. THE Browser_Client SHALL display each Claim_Update and Resolve_Update as a Timeline line with its Sequence_Number, Handle, timestamp, the target Task_Id, and for a Resolve_Update the Closing_Note.
6. THE Incomplete_Tail handling of Requirement 5 SHALL apply without change to Entries of Kind `claim` and `resolve`.

### Requirement 17: [Milestone 2] Task Board User Interface

**User Story:** As a participant on a phone, I want a task list with claim and resolve buttons, so that I can take and finish work with a thumb.

#### Acceptance Criteria

1. THE Browser_Client SHALL display a task list that shows, for every Task, the Task_Id, the text, the posting Handle, the Task_State, the Owner when present, and the Closing_Note when present.
2. WHERE the Task_State of a Task is `open`, THE Browser_Client SHALL display a CLAIM control for the Task.
3. WHERE the Task_State of a Task is `claimed` and the Handle_Key of the current Handle equals the Handle_Key of the Owner, THE Browser_Client SHALL display a RESOLVE control and a Closing_Note field for the Task.
4. WHERE the Task_State of a Task is `claimed` and the Handle_Key of the current Handle differs from the Handle_Key of the Owner, THE Browser_Client SHALL display the Owner in text and no RESOLVE control.
5. WHERE the Task_State of a Task is `resolved`, THE Browser_Client SHALL display no CLAIM control and no RESOLVE control.
6. WHEN a Task_State changes on the Ghost_Line_Server, THE Browser_Client SHALL update the task list within 2 seconds without a page reload.
7. WHILE a claim or resolve request is in progress, THE Browser_Client SHALL disable the control that started the request.
8. THE Browser_Client SHALL render the CLAIM control, the RESOLVE control and the Closing_Note field with touch targets of at least 44 px by 44 px.
9. THE Browser_Client SHALL display each rejection message in a text region with a contrast ratio of at least 7:1 and a label such as `ERROR`, so that the message does not rely on color alone.
10. THE Browser_Client SHALL lay out the task list without horizontal scrolling at a viewport width of 320 px and load no External_Resource.

### Requirement 18: [Milestone 2] Trusted-LAN Assumption and Non-Goal

**User Story:** As a staff member, I want the trust model stated plainly, so that nobody mistakes Handles for verified identities.

#### Acceptance Criteria

1. THE Ghost_Line_Server SHALL accept actions from every device that reaches the Ghost_Line_Server without a login, password or token.
2. THE Browser_Client SHALL display on the page a notice that the board runs on a trusted network, has no login, and does not verify names.
3. THE project README SHALL state that Ghost Line assumes a Trusted_LAN, has no authentication, and treats any person who enters a Handle as that Handle.
4. THE project README SHALL state that a deployment on a public free web host lets anyone who opens the URL post, claim and resolve under any Handle.
5. THE project README SHALL list authentication and per-person authorization as non-goals.

### Requirement 19: [Milestone 2] Property Test: A Task Never Has Two Owners

**User Story:** As a developer, I want a property-based test of ownership, so that the core rule "a task never has two owners" is verified over many generated interleavings.

#### Acceptance Criteria

1. THE test suite SHALL contain a fast-check property that generates sequences of posts (with and without the Task flag), claims and resolves from several Handles, including Handles that differ only in letter case and surrounding whitespace, and submits the actions in generated interleavings including concurrent submissions.
2. THE fast-check property SHALL check that every Task has at most one accepted Claim_Update in the Timeline and therefore at most one Owner.
3. THE fast-check property SHALL check that the Owner of every claimed or resolved Task equals the Handle of the accepted Claim_Update with the lowest Sequence_Number for that Task.
4. THE fast-check property SHALL check that, when at least two Handles claim the same open Task concurrently, exactly one claim is accepted and every other claim is rejected with a message that names the Owner.
5. THE fast-check property SHALL check that a claim is accepted if and only if the target is a Task in the state `open`, and that a resolve is accepted if and only if the target is a `claimed` Task, the submitting Handle_Key equals the Owner Handle_Key and the Closing_Note is valid.
6. THE fast-check property SHALL check that every rejected action leaves the Timeline, the Data_File bytes and the next Sequence_Number unchanged.
7. THE fast-check property SHALL check that replaying the Data_File after a simulated restart reproduces the same Task_State, Owner and Closing_Note for every Task.
8. THE test suite SHALL run the property for at least 100 generated cases and report the shrunk counterexample on failure.

### Requirement 20: [Milestone 2] Property Tests: Integrity Extended to Claim and Resolve

**User Story:** As a developer, I want the timeline integrity and data-file recovery properties to cover claim and resolve, so that all three actions keep the same guarantees.

#### Acceptance Criteria

1. THE test suite SHALL extend the properties of Requirement 7 criteria 1 to 4 so that the generated actions include accepted and rejected claims and resolves, and the Timeline still contains exactly the Sequence_Numbers 1 to N with no loss, no duplicate, no gap and no reordering.
2. THE test suite SHALL check that, for every generated Last_Seen_Number k, Catch_Up of Updates of all three Kinds followed by Task_State derivation yields the same Task_State, Owner and Closing_Note for every Task as the full Timeline.
3. THE test suite SHALL extend the truncation property of Requirement 7 criteria 5 and 6 so that the generated Entry sequences include Entries of Kind `claim` and `resolve`, and the Task_State after startup equals the Task_State derived from the preceding complete Entries.
4. THE test suite SHALL extend the malformed-Entry property of Requirement 7 criterion 7 so that the corruption includes a semantic violation in a non-last Entry, such as a second Claim_Update for one Task, and startup still fails with the Data_File unchanged.
5. THE test suite SHALL extend the round-trip property of Requirement 6 criteria 8 and 9 to Updates of Kind `claim` and `resolve`.
