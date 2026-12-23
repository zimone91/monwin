#!/bin/bash
{  # up to the brace at the end: bash reads all of it before it runs any, so a copy cut short runs nothing, and a file written over changes no wait
# MONwin: waits on the node for a pause between the blocks of your Monad validator, then runs your command. The script itself writes one
# file and changes nothing else on the machine.
#
#   bash 'wait-for-pause.sh' NEED=160 "PAUSES=131601362-131602431 131604765-131605913" "RUN=systemctl restart monad-bft monad-execution monad-rpc"
#
# NEED: the seconds your command needs from its start until the node is in sync again, with room to spare.
# PAUSES: each pair is your last round before a pause and your first round after it. The list comes from the page or from pauses.py. It
# has to be the one for this network and this validator, which the script cannot check.
# RUN: your command, in plain words: only letters, digits and / . _ @ : = + - can stand in it. No shell reads it, so anything else goes
# into a script of your own. If it is bash and a file, the script looks for that file before the wait, and not again. RUN runs on its
# own when the pause starts, so it has to bring the node back without you. No key and no closed window reaches it, and it cannot ask you
# anything. What it prints goes to wait-for-pause.log, in the folder where you start the script.
# NEED, PAUSES and RUN stand in this order. The names PAUSES and RUN are inside the quotes, and the name of this script has quotes of
# its own. So neither a start or end lost in copying nor a line break makes the line run your command without the check.
#
# It takes the first pause of the list whose first round is still ahead and that holds NEED and 17 rounds more: 4 after your last
# round, 9 for the clocks and 4 for the step to your command. It runs your command only when the newest round
# proposed in the log, read last and checked again to be fresh, is 4 to 60 rounds past your last round before the pause, and at least
# NEED seconds of the pause are still ahead, as long as a round takes at least 0.25 seconds and the clocks of the node and of the
# blocks differ by less than two seconds. Neither is a rule of the protocol (see Limits in the README). It also assumes that nothing
# holds the script for more than a second between its last check and your command. Your own block need not be in the log, and where
# the start of the next epoch is in doubt, your last round may be one in doubt. Measure your own restart.
#
# Run it as root, inside tmux. The wait can take hours, and a lost connection can end it.
#
# The current round is read from the log of monad-ledger-tail, a service of the monad package, from the round and block_ts_ms fields
# of its proposed_block lines. Nothing promises that format. A round is 1 to 15 digits, in a string or as a whole JSON number. If the
# newest round has a time the script cannot read, or two, or if a proposed block gives its round in another form, or a line gives a
# key twice, that read finds no round, and the script takes no older one in its place. A later read may find one. Needs Linux, for
# /proc/uptime, bash 5 or later, for EPOCHREALTIME, and journalctl, timeout, setsid and python3, which Ubuntu has.
# Returns what your command returns. If it cannot tell the round, if no pause of the list is long enough, if it missed the start, or if
# too little of the pause is left, it does not run your command and returns 1.
set -uo pipefail
die() { echo "wait-for-pause: $*" >&2; exit 1; }
FORM="give NEED, PAUSES and RUN, in this order, for example: bash 'wait-for-pause.sh' NEED=160 \"PAUSES=131601362-131602431 131604765-131605913\" \"RUN=systemctl restart monad-bft monad-execution monad-rpc\""
[[ $# = 3 && $1 == NEED=* && $2 == PAUSES=* && $3 == RUN=* ]] || die "$FORM"
NEED=${1#*=} PAUSES=${2#*=} RUN=${3#*=} LOG=wait-for-pause.log           # only what the line gives counts, not what the shell has from before
UNIT=${UNIT:-monad-ledger-tail}; STALE_MS=${STALE_MS:-5000}; READ_S=${READ_S:-10}; SLACK=${SLACK:-100}
CLEAR=4; LATE=60                    # rounds after the last own round: from here on our block is out, by the log; from here on it is too late
FAST_MS=250; AHEAD_MS=2000          # assumed: a round takes at least this; the clocks of the node and of the block differ by at most this
FAR=60000                           # rounds: no schedule is known further ahead than this
HANDOFF=4                           # rounds for the step from the last check to your command: a second at the fastest

[[ $NEED =~ ^[1-9][0-9]{0,3}$ ]] || die "NEED is the number of seconds your command needs, for example NEED=160"
[[ $READ_S =~ ^[1-9][0-9]?$ && $STALE_MS =~ ^[1-9][0-9]{2,4}$ && $SLACK =~ ^(0|[1-9][0-9]{0,3})$ ]] || die "READ_S, STALE_MS and SLACK are small whole numbers without leading zeros; leave them out for the defaults"
[[ $PAUSES =~ ^[1-9][0-9]{0,11}-[1-9][0-9]{0,11}(\ [1-9][0-9]{0,11}-[1-9][0-9]{0,11})*$ ]] || die "give the list of pauses, for example \"PAUSES=131601362-131602431 131604765-131605913\""
last=0; for p in $PAUSES; do
  (( 10#${p%-*} < 10#${p#*-} )) || die "in $p the first round is not before the second one"
  (( 10#${p%-*} >= last )) || die "the pauses of the list do not follow each other at $p; the pauses of one validator always do. Take a new list"
  last=$((10#${p#*-})); done
[[ $RUN =~ ^[A-Za-z0-9/._@:=+-]+(\ [A-Za-z0-9/._@:=+-]+)*$ ]] || die "RUN is your command in plain words: letters, digits and / . _ @ : = + - only. Put anything else into a script of your own, for example \"RUN=bash ./my-upgrade.sh\""
# Before the wait the script can see whether the program of RUN is there and may run, and whether the file for bash is there. Bash looks
# for a name without a slash in this folder, then in the PATH.
read -ra run <<<"$RUN"; prog=$(type -P -- "${run[0]}") && [[ -f $prog && -x $prog ]] || die "there is no program ${run[0]} here"
if [[ ${prog##*/} == bash && ${run[1]:-} != [-+]* ]]; then
  file=${run[1]:-}; [[ -e $file ]] || file=$(type -P -- "$file")
  [[ -f $file && -r $file ]] || die "there is no file ${run[1]:+${run[1]} }here for bash to run"
fi
command -v setsid >/dev/null || die "setsid is needed to run the command"
command -v python3 >/dev/null || die "python3 is needed to read the log"
[[ ${EPOCHREALTIME:-} =~ ^[0-9]+[.,][0-9]{6}$ ]] || die "bash 5 or later is needed: the script reads its clock in microseconds from EPOCHREALTIME"
need=$(( (NEED * 1000 + FAST_MS - 1) / FAST_MS ))                     # rounds that NEED seconds may take at the fastest
clocks=$(( (AHEAD_MS + FAST_MS) / FAST_MS ))                          # rounds the answer counts for the clocks even with a block that is new

# The newest proposed block in the log, as "round stamp_ms", or nothing; a failed read gives nothing. A round is 1 to 15 digits in a
# string, or a whole JSON number below 10^15 (not true or false); the newest round is the highest, whatever its stamp. If a proposed
# block gives its round in another form, if a line gives a key twice, if the stamp of the newest round is not digits in a string, or if
# the log gives that round two stamps, there is nothing: never an older round in its place. A later read may find one. A proposed block
# without a round does not count. The read and the parse together get READ_S seconds, then both are stopped. Its age is counted apart,
# by young().
# No "-n" for journalctl: with --since it gives the first lines of the range on Ubuntu 22.04, not the last ones.
read -r -d '' NEWEST <<'PY'
import json, re, sys
top, stamps, twice = None, set(), False
def once(pairs):                                   # every object of a line: a key that comes twice makes the line say two things
    global twice
    twice = twice or len({k for k, _ in pairs}) < len(pairs); return dict(pairs)
for line in sys.stdin:
    twice = False
    try: f = json.loads(line, object_pairs_hook=once).get("fields")
    except Exception: continue
    if twice: sys.exit()
    if not isinstance(f, dict) or f.get("message") != "proposed_block" or "round" not in f: continue
    r, t = f["round"], f.get("block_ts_ms")
    if isinstance(r, str) and re.fullmatch(r"[0-9]{1,15}", r): r = int(r)
    elif type(r) is not int or not 0 <= r < 10 ** 15: sys.exit()     # another form, true and false too: it may be the newest round
    if top is None or r > top: top, stamps = r, set()
    if r == top: stamps.add(int(t) if isinstance(t, str) and re.fullmatch(r"[0-9]{1,15}", t) else None)
if len(stamps) == 1 and None not in stamps: print(top, *stamps)
PY
# The inner bash does not end on TERM, so timeout waits for it the 2 s of -k and then kills the whole group: a journalctl or python3
# that does not stop on TERM does not outlive the read, nor keeps the script waiting for the end of its output.
# The inner bash starts anew at every read, once a second. LC_ALL=C because with a locale that this machine does not have it would print
# a warning each time, and that would push NEED and your command off the screen.
# The single quotes are meant: the inner bash reads $1 and $2.
# shellcheck disable=SC2016
fresh() { LC_ALL=C timeout -k 2 "$READ_S" bash -o pipefail -c 'trap : TERM; journalctl -u "$1" --since=-30s --no-pager -o cat 2>/dev/null | python3 -I -c "$2"' _ "$UNIT" "$NEWEST"; }
# True when a stamp in milliseconds is fresh by the clock of this machine at this moment: at most STALE_MS old and at most AHEAD_MS
# ahead, both held in microseconds, before any rounding: a stamp 2000.9 ms ahead is refused. The clock of bash itself, so that no
# outside command can hold the check. Asked right before every decision, so that the time of reading counts too. It leaves the age in
# ms, for the last check, counted up from microseconds: a block 250.9 ms old is 251 ms old.
young() { local us=${EPOCHREALTIME/[.,]/} age; (( age = us - $1 * 1000, age >= -AHEAD_MS * 1000 && age <= STALE_MS * 1000 )) && (( ms = age >= 0 ? (age + 999) / 1000 : age / 1000, 1 )); }
# The newest round of the log as "round stamp_ms" when the read worked and its block is fresh, else nothing
look() { local g; g=$(fresh) && [ -n "$g" ] && young "${g#* }" && echo "$g"; }
# Whole seconds since boot into up: a clock that never jumps. Built-in commands only, and no subshell, so the last check can use it too.
# A read that fails ends the script, wherever it is.
uptime_s() { local u; read -r u _ < /proc/uptime && [[ $u =~ ^[0-9]+ ]] || die "cannot read /proc/uptime"; up=${BASH_REMATCH[0]}; }

# Before the first read, so that a person sees at once whether the script has the whole line.
echo "Your command: $RUN"
for _ in 1 2 3 4 5; do got=$(look) && break; sleep 1; done
[ -n "$got" ] || die "no fresh round in the log of $UNIT. Is the node in sync, and does the service run? To start it: systemctl start $UNIT"
now=${got% *}
from=""; for p in $PAUSES; do
  a=$((10#${p%-*})); b=$((10#${p#*-}))
  (( now < a )) || continue
  if (( b - a - CLEAR - clocks - HANDOFF >= need )); then from=$a; to=$b; break; fi   # what the last check will ask for, at least
  echo "Skipping $p: it holds less than NEED=$NEED s after the margins."
done
[ -n "$from" ] || die "no pause of the list is ahead and long enough for NEED=$NEED s. Take a new list, or a smaller NEED if your restart is faster"
(( to - now <= FAR )) || die "the pause $from-$to of the list ends $((to - now)) rounds from now, further than a schedule is ever known. Is the list for this network and this validator?"
[ -n "${TMUX:-}${STY:-}" ] || echo "Note: this does not look like tmux. If the connection drops, the wait can end."
uptime_s; t0=$up
left=$(( (from - now) * 3 / 10 )); end=$(( t0 + left * 4 / 3 + SLACK ))
# The log of the command, opened once and before the wait: a folder or a disk that takes none ends the script here. It is for its owner
# only, because a command can print a password, as systemctl status does with that of the keys of monad-bft.
[[ ! -L $LOG && ( ! -e $LOG || -f $LOG ) ]] || die "$LOG in this folder is not a plain file"
( umask 077; : >> "$LOG" ) && chmod 600 "$LOG" && exec 3>> "$LOG" && TZ=UTC printf '%(%FT%TZ)T NEED=%s PAUSES=%s-%s RUN=%s\n' -1 "$NEED" "$from" "$to" "$RUN" >&3 || die "cannot write $LOG in this folder"
echo "Round $now. The next pause starts after round $from, in about $((left / 60)) min $((left % 60)) s, and lasts about $(( (to - from) * 3 / 10 )) s. NEED=$NEED s."
shown=""
while :; do
  got=$(look)
  uptime_s
  (( up < end )) || die "round $from did not come in time"          # also after a read that took long
  if [ -n "$got" ]; then
    now=${got% *}; stamp=${got#* }
    (( now >= from + CLEAR )) && break                               # four rounds past our last round: our block is out, by the log
    m=$(( (from - now) / 200 )); [ "$m" = "$shown" ] || { shown=$m; echo "  about $m min left"; }
  fi
  sleep 1
done
(( now <= from + LATE )) || die "missed the start of the pause: round $now. Run it again"
# Everything that can stop or wait comes before the last check, this line too: a terminal stopped with Ctrl-S holds it, and the time it
# holds counts in the check below. So the line promises nothing: whether the command runs is for the check to say.
echo "Round $now. Checking whether the command may run. What it prints goes to $PWD/$LOG."
# The last check, and the only one of what is left: with built-in commands only, so nothing outside the script can hold it. The time
# is not up, the block is still fresh by the same rule as every read, and NEED fits, counted from this moment, with the clocks as far
# apart as they may be and a second for the step to your command. From here on no key ends or holds the script, nothing is written and
# nothing is opened. The command then takes the place of the script. A new process, as & makes one, takes Ctrl-Z for a moment, and fg
# could start it minutes later without a check. set +x +v +m turns off what can come with the environment: a trace, which a terminal
# stopped with Ctrl-S would hold, and job control, which brings Ctrl-Z back.
set +x +v +m; trap '' INT QUIT TSTP
uptime_s
(( up < end )) || die "round $from did not come in time"
young "$stamp" || die "round $now of the log is no longer fresh. Run it again"
# What is left of the pause after the margins: the age of the block with the clocks as far apart as they may be, and the step.
(( lag = (ms + AHEAD_MS + FAST_MS - 1) / FAST_MS, rest = to - now - lag - HANDOFF, rest >= need )) || { (( rest > 0 )) || rest=0
  die "round $now: $rest rounds of the pause are left after the margins for the clocks and for the step to the command, and NEED=$NEED s may take $need. Run it again"; }
# The command gets a session of its own, without a terminal: no key and no closed window reaches it. setsid itself keeps the input of
# the terminal and waits: with nobody there, a terminal that runs only this script would close before the end. Its output goes to the
# log from the first moment: a new bash can print a warning, on the locale for one, and a terminal stopped with Ctrl-S would hold the
# start there. With -p this bash does not read BASH_ENV or SHELLOPTS.
# shellcheck disable=SC2016
exec setsid -w bash -p -c 'exec "$@" < /dev/null' _ "${run[@]}" >&3 2>&1 3>&-
}
