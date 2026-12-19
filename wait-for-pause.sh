#!/bin/bash
# MONwin: waits for a pause between the blocks of your Monad validator, then returns. It changes nothing on the machine.
#
#   bash wait-for-pause.sh "131601362-131602431 131604765-131605913" && systemctl restart monad-bft monad-execution monad-rpc
#
# Run it inside tmux. The wait can take an hour, and a lost connection would end it. What you put after && runs
# on its own when the pause starts, so it has to bring the node back without you.
#
# Each pair is your last round before a pause and your first round after it. The list comes from the page or from pauses.py.
# The current round is read from the log of monad-ledger-tail, a service of the monad package. Run as root, or as a user who may read it.
# Returns 0 when a pause has just started. Returns 1 if it cannot tell the round, if the list is over, or if it missed the start.
set -uo pipefail
PAUSES=${1:-${PAUSES:-}}; UNIT=${UNIT:-monad-ledger-tail}; STALE_MS=${STALE_MS:-5000}
die() { echo "wait-for-pause: $*" >&2; exit 1; }
# The newest round in the log, or nothing if its block is more than 5 seconds old: a node that is behind would stop too late.
# No "-n" for journalctl: with --since it gives the first lines of the range on Ubuntu 22.04, not the last ones.
round() {
  local line r t
  line=$(journalctl -u "$UNIT" --since=-30s --no-pager -o cat 2>/dev/null | grep '"proposed_block"' | tail -n 1)
  r=$(sed -n 's/.*"round":"\([0-9]*\)".*/\1/p' <<<"$line"); t=$(sed -n 's/.*"block_ts_ms":"\([0-9]*\)".*/\1/p' <<<"$line")
  [ -n "$r" ] && [ -n "$t" ] && [ $(( $(date +%s%3N) - t )) -le "$STALE_MS" ] && echo "$r"
}
[[ $PAUSES =~ ^[0-9]+-[0-9]+(\ [0-9]+-[0-9]+)*$ ]] || die "give the list of pauses, for example \"131601362-131602431 131604765-131605913\""
for _ in 1 2 3 4 5; do now=$(round); [ -n "$now" ] && break; sleep 1; done
[ -n "$now" ] || die "no fresh round in the log of $UNIT. Is the node in sync, and does the service run? To start it: systemctl start $UNIT"
from=""; for p in $PAUSES; do if [ "$now" -lt "${p%-*}" ]; then from=${p%-*}; to=${p#*-}; break; fi; done
[ -n "$from" ] || die "all pauses of the list are over, take a new list"
[ -n "${TMUX:-}${STY:-}" ] || echo "Note: this does not look like tmux. If the connection drops, the wait ends."
left=$(( (from - now) * 3 / 10 )); end=$(( $(date +%s) + left * 4 / 3 + 100 ))
echo "Round $now. The next pause starts after round $from, in about $((left / 60)) min $((left % 60)) s, and lasts about $(( (to - from) * 3 / 10 )) s. Ctrl-C to stop waiting."
shown=""
while now=$(round); [ "${now:-0}" -lt $((from + 4)) ]; do   # 4 rounds later our own block is safely in the chain
  [ "$(date +%s)" -lt "$end" ] || die "round $from did not come in time"
  if [ -n "$now" ]; then m=$(( (from - now) / 200 )); [ "$m" = "$shown" ] || { shown=$m; echo "  about $m min left"; }; fi
  sleep 1
done
[ "$now" -le $((from + 60)) ] || die "missed the start of the pause, run it again"
echo "Round $now. The pause has started."
