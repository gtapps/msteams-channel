# Reactions

Claude can add a reaction to a message with the `react` tool. The reaction
appears as the bot. It accepts the six classic Teams reactions: `like`, `heart`,
`laugh`, `surprised`, `sad` and `angry`.

This uses the Teams bot API, which Microsoft
[released for agents on 10 July 2026](https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/agent-reactions).
It needs no extra permission, sign-in or manifest change.

## Limits

- Teams allows two reaction changes per second across all of the bot's
  conversations.
- The tool only adds reactions. It does not remove them.
- Reactions people add to the bot's messages are not forwarded to Claude.

## Why older versions could not

Up to 0.0.2 this plugin used Microsoft Graph's
[`setReaction`](https://learn.microsoft.com/en-us/graph/api/chatmessage-setreaction),
which needs a signed-in user and always refused the bot with a `412`.
