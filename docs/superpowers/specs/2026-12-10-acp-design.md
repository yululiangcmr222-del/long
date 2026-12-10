# Long as a local ACP agent

Expose ACP v1 over stdio for trusted local workspaces. The ACP client starts Long and owns thread selection; Long retains model settings, execution and persistence. Each new session binds one absolute project directory. A prompt streams text and tool status and settles after persistence. Cancellation targets only that session's active turn.

## Approaches

Use the client's existing custom ACP command support rather than maintaining a client fork. Reuse Long's chat service, as its CLI does, instead of assembling a second agent runtime. Use a direct Node entry command; the workspace currently ships no `long` bin. No registry publication, automatic delegation, approval UI or cross-process session resumption in this release. Workspace separation is routing, not sandboxing.
