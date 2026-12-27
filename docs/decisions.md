# Design decisions

Why the plugin works the way it does.

## The rules come first

The plugin only reviews requests that OpenCode's own rules leave at `ask`. What a rule allows runs without a review, and
a configured `deny` never reaches the plugin.

## It approves or asks, it never denies

A wrong `ask` costs one click. A wrong `deny` blocks work without the user seeing it. So only a clear `ALLOW` changes
anything: an `ASK`, an unknown answer, a timeout or an error in the plugin all leave the request with the user. Hard
blocks belong in OpenCode's `policies`.

## The model sees the whole command and none of the conversation

A permission request lists each subcommand on its own, which hides what a variable holds. The plugin keeps the command
as the agent wrote it and shows that instead. It leaves the conversation out, because it costs tokens and can carry text
from files and web pages the agent has read. The price is that the reviewer doesn't know what you asked for, so a risky
command you wanted still needs a click.

## The plugin works out where paths are

Models get path prefixes wrong in long commands. The plugin resolves the absolute paths it finds and tells the model
whether each one is inside the project, in a temporary folder or in a script place.

The prompt never calls those script places "trusted". In tests, a model read that word as "free to delete".

## Deleting is stricter than writing

Files can be read, created, changed and moved anywhere without a question. Deleting is free only inside the project, in
temporary folders, and for build output, caches and logs. Anything else may belong to another project.

## Code is judged by what it does

Code the command writes itself is judged by the same rules as the rest of it. A script from the project or a script place
may run without the model seeing inside. Downloaded or encoded code always goes to the user.

## One verdict per call

A command can need two permissions, and agents repeat commands. The verdict is reused for the same call for
`cacheMinutes`. An `ASK` is kept too: asking again until a model says yes would defeat the review.

## The session's model is the last attempt

When every configured model fails, the plugin asks the model the session is using. It already sees the conversation, so
the command doesn't reach a new provider.

## A subagent follows its main session

OpenCode gives a subagent its own rules. If the main session's rules allow a request, the plugin allows it for the
subagents of that session too, without asking a model. This covers every permission action, not only the ones in
`actions`: a session set to never ask shouldn't be interrupted by its subagents. An `ask` rule on the subagent itself
therefore has no effect in such a session, while its `deny` rules still apply.

If the main session doesn't allow the request, it is handled as usual. The main session is checked before the reused
verdicts, because sessions share those and can have different rules.
