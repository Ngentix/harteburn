# Team charter: `<team name>`

One page. It says who decides what on this team. Change it only in a commit the product owner has read.

**Nothing enforces who approves yet.** This page is an agreement between people.

## The team

| Who | Seat |
|---|---|
| `<product owner's name>` | Product owner, a person |
| `<each builder's name>` | Builder, a person |
| The Prover, an agent (`harteburn:prover`) | Tester. It holds no license seat |

## Who decides what

| Decision | Who decides |
|---|---|
| What we build next, and what "done" means for it | The product owner |
| How it is built | The builder |
| Whether a piece does what its acceptance walkthrough says | The Prover |
| Whether a piece ships | The product owner, after the Prover's verdict |

## Acceptance criteria

Every piece meets these before it ships:

- The Prover's verdict on it is "proven", or "proven, gaps to pin" with the gaps pinned.
- `<your own criterion, for example: the support lead has tried it>`

## Sign-off

- The person who built a piece does not approve it.
- A Done line changes only after the product owner agrees. Claude records the change, the date and who agreed in the board's scope list.
- An agent never approves for a person.

## Approval

Approved by `<product owner's name>` on `<date, YYYY-MM-DD>`, commit `<the commit you read>`.
