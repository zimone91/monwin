#!/bin/bash
# MONwin: waits on the node for a pause between the blocks of your Monad validator, then returns. It changes nothing on the machine.
#
#   NEED=160 bash wait-for-pause.sh "131601362-131602431 131604765-131605913" && systemctl restart monad-bft monad-execution monad-rpc
#
# NEED: the seconds your command needs from the moment this script returns until the node is in sync again, with room to spare.
# The script returns 0 only when the log shows your last round before the pause four rounds back and at least NEED seconds of the
# pause are still ahead, as long as a round takes at least 0.25 seconds and the clocks of the node and of the blocks differ by less
# than two seconds. Neither is a rule of the protocol (see Limits in the README). Measure your own restart.
#
# Run it inside tmux. The wait can take an hour, and a lost connection can end it. What you put after && runs on its own when the
# pause starts, so it has to bring the node back without you.
#
# Each pair is your last round before a pause and your first round after it. The list comes from the page or from pauses.py.
# The current round is read from the log of monad-ledger-tail, a service of the monad package. Run as root, or as a user who may read
# that log. Needs bash, journalctl, timeout and python3, which Ubuntu has.
# Returns 1 if it cannot tell the round, if no pause of the list is long enough, if it missed the start, or if too little of the pause is left.
set -uo pipefail
die() { echo "wait-for-pause: $*" >&2; exit 1; }
[ $# -le 1 ] || die "give the list of pauses as one argument, in quotes, for example \"131601362-131602431 131604765-131605913\""
if [ $# -gt 0 ]; then PAUSES=$1; else PAUSES=${PAUSES:-}; fi           # an empty argument is an empty list, not the old one
UNIT=${UNIT:-monad-ledger-tail}; NEED=${NEED:-160}; STALE_MS=${STALE_MS:-5000}; READ_S=${READ_S:-10}; SLACK=${SLACK:-100}
CLEAR=4; LATE=60                    # rounds after the last own round: from here on our block is out, by the log; from here on it is too late
FAST_MS=250; AHEAD_MS=2000          # assumed: a round takes at least this; the clocks of the node and of the block differ by at most this
FAR=60000                           # rounds: no schedule is known further ahead than this
HANDOFF=4                           # rounds for the step from this script to the command after &&: a second at the fastest

[[ $NEED =~ ^[1-9][0-9]{0,3}$ ]] || die "NEED is the number of seconds your restart needs, for example NEED=160"
[[ $READ_S =~ ^[1-9][0-9]?$ && $STALE_MS =~ ^[1-9][0-9]{2,4}$ && $SLACK =~ ^(0|[1-9][0-9]{0,3})$ ]] || die "READ_S, STALE_MS and SLACK are small whole numbers without leading zeros; leave them out for the defaults"
[[ $PAUSES =~ ^[1-9][0-9]{0,11}-[1-9][0-9]{0,11}(\ [1-9][0-9]{0,11}-[1-9][0-9]{0,11})*$ ]] || die "give the list of pauses, for example \"131601362-131602431 131604765-131605913\""
last=0; for p in $PAUSES; do
  (( 10#${p%-*} < 10#${p#*-} )) || die "in $p the first round is not before the second one"
  (( 10#${p%-*} >= last )) || die "the pauses of the list do not follow each other at $p; the pauses of one validator always do. Take a new list"
  last=$((10#${p#*-})); done
command -v python3 >/dev/null || die "python3 is needed to read the log"
need=$(( (NEED * 1000 + FAST_MS - 1) / FAST_MS ))                     # rounds that NEED seconds may take at the fastest
clocks=$(( (AHEAD_MS + FAST_MS) / FAST_MS ))                          # rounds the answer counts for the clocks even with a block that is new

# The newest proposed block in the log, as "round stamp_ms", or nothing; a failed read gives nothing. The read and the parse together
# get READ_S seconds, then both are stopped. Its age is counted apart, by age().
# No "-n" for journalctl: with --since it gives the first lines of the range on Ubuntu 22.04, not the last ones.
read -r -d '' NEWEST <<'PY'
import json, re, sys
best = None
for line in sys.stdin:
    try: f = json.loads(line).get("fields")
    except Exception: continue
    if not isinstance(f, dict) or f.get("message") != "proposed_block": continue
    r, t = f.get("round"), f.get("block_ts_ms")
    if isinstance(r, str) and isinstance(t, str) and re.fullmatch(r"[0-9]{1,15}", r) and re.fullmatch(r"[0-9]{1,15}", t) and (best is None or int(r) > best[0]):
        best = (int(r), int(t))
if best: print(best[0], best[1])
PY
# The single quotes are meant: the inner bash reads $1 and $2.
# shellcheck disable=SC2016
fresh() { timeout -k 2 "$READ_S" bash -o pipefail -c 'journalctl -u "$1" --since=-30s --no-pager -o cat 2>/dev/null | python3 -I -c "$2"' _ "$UNIT" "$NEWEST"; }
# Milliseconds since a stamp, by the clock of this machine at this moment, or nothing: a block older than STALE_MS, or one more than
# AHEAD_MS ahead of the clock, does not count. Asked right before every decision, so that the time of reading counts too.
age() { local now; now=$(date +%s%3N) && [[ $now =~ ^[0-9]{13}$ ]] || return 1; (( now - $1 >= -AHEAD_MS && now - $1 <= STALE_MS )) || return 1; echo $(( now - $1 )); }
uptime_s() { local u; read -r u _ < /proc/uptime && [[ $u =~ ^[0-9]+ ]] && echo "${BASH_REMATCH[0]}"; }   # seconds since boot: a clock that never jumps

got=""; for _ in 1 2 3 4 5; do got=$(fresh) && [ -n "$got" ] && age "${got#* }" >/dev/null && break; got=""; sleep 1; done
[ -n "$got" ] || die "no fresh round in the log of $UNIT. Is the node in sync, and does the service run? To start it: systemctl start $UNIT"
now=${got% *}
from=""; for p in $PAUSES; do
  a=$((10#${p%-*})); b=$((10#${p#*-}))
  (( now < a )) || continue
  if (( b - a - CLEAR - clocks - HANDOFF >= need )); then from=$a; to=$b; break; fi   # what the last check will ask for, at least
  echo "Skipping $p: it holds less than NEED=$NEED s after the start."
done
[ -n "$from" ] || die "no pause of the list is ahead and long enough for NEED=$NEED s. Take a new list, or a smaller NEED if your restart is faster"
(( to - now <= FAR )) || die "the pause $from-$to of the list ends $((to - now)) rounds from now, further than a schedule is ever known. Is the list for this network and this validator?"
[ -n "${TMUX:-}${STY:-}" ] || echo "Note: this does not look like tmux. If the connection drops, the wait can end."
t0=$(uptime_s) || die "cannot read /proc/uptime"
left=$(( (from - now) * 3 / 10 )); end=$(( t0 + left * 4 / 3 + SLACK ))
echo "Round $now. The next pause starts after round $from, in about $((left / 60)) min $((left % 60)) s, and lasts about $(( (to - from) * 3 / 10 )) s. NEED=$NEED s. Ctrl-C to stop waiting."
shown=""
while :; do
  got=$(fresh) && [ -n "$got" ] && age "${got#* }" >/dev/null || got=""
  t=$(uptime_s) || die "cannot read /proc/uptime"
  (( t < end )) || die "round $from did not come in time"           # also after a read that took long
  if [ -n "$got" ]; then
    now=${got% *}; stamp=${got#* }
    (( now >= from + CLEAR )) && break                               # four rounds past our last round: our block is out, by the log
    m=$(( (from - now) / 200 )); [ "$m" = "$shown" ] || { shown=$m; echo "  about $m min left"; }
  fi
  sleep 1
done
(( now <= from + LATE )) || die "missed the start of the pause: round $now. Run it again"
ms=$(age "$stamp") || die "round $now of the log is no longer fresh. Run it again"
lag=$(( (ms + AHEAD_MS + FAST_MS - 1) / FAST_MS ))                  # rounds the network may be ahead of our log
(( to - now - lag - HANDOFF >= need )) || die "round $now: only $(( to - now - lag - HANDOFF )) rounds of the pause are left, and NEED=$NEED s may take $need. Run it again"
# Everything that can stop or wait comes before the last check, this line too: a terminal stopped with Ctrl-S holds it, and the time it
# holds counts in the check below.
echo "Round $now. The pause has started, at least $(( (to - now - lag - HANDOFF) * FAST_MS / 1000 )) s of it are left now. One last check, then the command after && runs."
# The last check, with built-in commands only, so nothing outside the script can hold it: the time is not up, the block is still fresh,
# and NEED fits, counted from this moment, with the clocks as far apart as they may be and a second for the step to the next command.
# Nothing is written between the check and the exit.
read -r up _ < /proc/uptime || die "cannot read /proc/uptime"
us=${EPOCHREALTIME/[.,]/}                                           # microseconds; bash writes the point of the locale
(( ms = us / 1000 - stamp, lag = (ms + AHEAD_MS + FAST_MS - 1) / FAST_MS, ${up%%.*} < end && ms >= -AHEAD_MS && ms <= STALE_MS && to - now - lag - HANDOFF >= need )) && exit 0
(( ${up%%.*} < end )) || die "round $from did not come in time"
(( ms >= -AHEAD_MS && ms <= STALE_MS )) || die "round $now of the log is no longer fresh. Run it again"
die "round $now: only $(( to - now - lag - HANDOFF )) rounds of the pause are left, and NEED=$NEED s may take $need. Run it again"
