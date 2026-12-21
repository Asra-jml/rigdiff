# Input is one page of GitHub REST issues. Output is one JSON object per candidate.
# Only maintainer-authored cards qualify. Never execute values in a card.
.[] | select(.state == "open" and (.pull_request | not) and (.assignees | length) == 0)
| select(.user.login == "Sabdikay" and any(.labels[]; .name == "help wanted"))
| . as $issue
| (.body // "" | split("```json\n")[1:][] | split("\n```")[0] | fromjson?)
| select(type == "object" and .format == "rigdiff-task-v1")
| select(.level == "starter" or .level == "intermediate")
| select([.files, .checks, .acceptance] | all(type == "array" and length > 0 and all(.[]; type == "string")))
| {number: $issue.number, title: $issue.title, url: $issue.html_url,
   comments: $issue.comments, updated: $issue.updated_at, task: .}
