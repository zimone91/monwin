#!/bin/bash
# Tests of wait-for-pause.sh with a pretend log. No Monad machine needed, but Linux: bash test/wait.test.sh. No root needed.
[ "$(uname)" = Linux ] || { echo "test/wait.test.sh needs Linux"; exit 2; }
cd "$(dirname "$0")/.." || exit 1
T=$(mktemp -d) || { echo "cannot make a temporary folder"; exit 1; }
[ -n "$T" ] && [ -d "$T" ] || { echo "cannot make a temporary folder"; exit 1; }
trap 'rm -rf -- "$T"' EXIT
[ -z "${INNER:-}" ] || exit 3                                     # only the first check below runs this file once more
mkdir "$T/bin" "$T/d" "$T/p" || exit 1; bad=0

# The pretend journalctl: each call takes the first line of $Q, "round age_ms exit_code sleep_s deaf form", and keeps the last line for
# good. age_ms =N: the stamp is N itself, for a clock that is held. deaf=1: it does not stop on TERM, and leaves the mark $Q.deaf if it is
# still alive when its sleep ends. form, for the newest block: num, its stamp a JSON number; null, no stamp; int, its round a JSON number;
# twice, a second line of the same round 9 s older; float, exp, long: its round as 1004.0, as 1.004e3, as 16 digits in a string; dupkey,
# two stamps in its one line. Each round it makes is added to $Q.made, when its stamp is made.
# Around the newest proposed block it prints lines that must not count: another message that names proposed_block, one without a round, a finalized block.
cat > "$T/bin/journalctl" <<'J'
#!/bin/bash
read -r r age rc nap deaf form < "$Q"; [ "$(wc -l < "$Q")" -gt 1 ] && sed -i 1d "$Q"
[ "$r" = none ] && exit 0                                          # nothing at all, and no error: a log without a proposed block
[ "${deaf:-0}" = 1 ] && trap '' TERM
sleep "${nap:-0}"; [ "${deaf:-0}" = 1 ] && touch "$Q.deaf"; now=$(command -p date +%s%3N)
case $age in =*) ts=${age#=} ;; *) ts=$((now - ${age:-0})) ;; esac
line() { printf '{"timestamp":"x","level":"INFO","fields":{"message":"%s","round":"%s","parent_round":"%s","epoch":"2629","block_ts_ms":"%s"}}\n' "$1" "$2" "$(($2 - 1))" "$3"; }
printf '{"fields":{"message":"other","note":"proposed_block","round":"%s","block_ts_ms":"%s"}}\n' "$((r + 500))" "$ts"
printf '{"fields":{"message":"proposed_block"}}\n'
line proposed_block $((r - 2)) $((ts - 600)); line finalized_block $((r - 3)) $((ts - 700)); line proposed_block $((r - 1)) $((ts - 300))
case ${form:-} in
  num) printf '{"fields":{"message":"proposed_block","round":"%s","block_ts_ms":%s}}\n' "$r" "$ts" ;;
  null) printf '{"fields":{"message":"proposed_block","round":"%s","block_ts_ms":null}}\n' "$r" ;;
  int) printf '{"fields":{"message":"proposed_block","round":%s,"block_ts_ms":"%s"}}\n' "$r" "$ts" ;;
  twice) line proposed_block "$r" "$ts"; line proposed_block "$r" $((ts - 9000)) ;;
  float) printf '{"fields":{"message":"proposed_block","round":%s.0,"block_ts_ms":"%s"}}\n' "$r" "$ts" ;;
  exp) printf '{"fields":{"message":"proposed_block","round":%s.%se%s,"block_ts_ms":"%s"}}\n' "${r:0:1}" "${r:1}" "$(( ${#r} - 1 ))" "$ts" ;;
  long) printf '{"fields":{"message":"proposed_block","round":"%016d","block_ts_ms":"%s"}}\n' "$r" "$ts" ;;
  dupkey) printf '{"fields":{"message":"proposed_block","round":"%s","block_ts_ms":"%s","block_ts_ms":"%s"}}\n' "$r" "$((ts - 500))" "$ts" ;;
  *) line proposed_block "$r" "$ts" ;;
esac
echo "$r" >> "$Q.made"
exit "${rc:-0}"
J
printf '#!/bin/bash\nsleep 30\nexit 1\n' > "$T/d/date"      # a date that hangs: the script must not need one
printf 'unset EPOCHREALTIME\n' > "$T/bash4"                       # for BASH_ENV: a bash without the clock of bash 5
# a python3 that is held back PYNAP seconds from its second call on, as a machine under load may hold a process back; PYDEAF=1: deaf to TERM
printf '#!/bin/bash\n[ "${PYDEAF:-0}" = 1 ] && trap "" TERM\nn=$(( $(cat "$Q.n" 2>/dev/null || echo 0) + 1 )); echo $n > "$Q.n"\n[ "$n" -ge 2 ] && sleep "${PYNAP:-0}"\nexec /usr/bin/python3 "$@"\n' > "$T/p/python3"
chmod +x "$T/bin/journalctl" "$T/d/date" "$T/p/python3"

q() { tr '|' '\n' <<<"$1" > "$T/q"; rm -f "$T/q.n" "$T/q.made"; }  # the log the next run will see
w() { env Q="$T/q" PATH="$T/bin:$PATH" TMUX=x "$@"; }                # run with the pretend journalctl
check() {                                                           # name, expected exit code, patterns joined by " ;; ", then the command
  local name=$1 want=$2 pats=$3 out code ok=1 pat; shift 3; local t0; t0=$(date +%s)
  out=$("$@" 2>&1); code=$?; took=$(( $(date +%s) - t0 ))
  [ "$code" = "$want" ] || ok=0
  while IFS= read -r pat; do [ -z "$pat" ] || grep -qE -- "$pat" <<<"$out" || ok=0; done <<<"${pats// ;; /$'\n'}"
  if [ $ok = 1 ]; then echo "ok   $name"; else echo "FAIL $name: exit $code"; sed 's/^/     /' <<<"$out"; bad=$((bad + 1)); fi
}
run() { w timeout 60 bash wait-for-pause.sh "$@"; }

# the test itself stops when it has no folder of its own, before it writes anything (with root, an empty folder name meant /bin)
check stops-without-a-temporary-folder 1 'cannot make a temporary folder' env TMPDIR=/nonexistent/monwin INNER=1 bash test/wait.test.sh

# when it returns 0: four rounds after our last block, with NEED seconds of the pause still ahead (NEED=160 s: 640 rounds at 0.25 s)
q "999 0|1000 0|1001 0|1002 0|1003 0|1004 0"; check starts-four-rounds-after-our-block 0 '^Round 1004\. Checking whether the command may run\.$' run "1000-2000"
q "999 0|1003 0"; check not-on-our-block-or-the-three-after 1 'round 1000 did not come in time' w SLACK=1 timeout 60 bash wait-for-pause.sh "1000-2000"
q "999 0|1004 0"; check takes-the-first-pause-ahead 0 'after round 1000, ;; ^Round 1004\. Checking whether the command may run' run "500-900 1000-2000"
q "999 0|1604 0"; check skips-a-pause-shorter-than-NEED 0 '^Skipping 1000-1500: it holds less than NEED=160 s after the margins\.$ ;; ^Round 1604\. Checking whether the command may run' run "1000-1500 1600-2600"
q "999 0"; check refuses-when-no-pause-is-long-enough 1 'no pause of the list is ahead and long enough' run "1000-1500"
q "999 0|1004 0"; check a-smaller-NEED-fits-a-shorter-pause 0 '^Round 1004\. Checking whether the command may run' w NEED=100 timeout 60 bash wait-for-pause.sh "1000-1500"
q "999 0|1800 0"; check refuses-after-the-end-of-the-pause 1 'missed the start of the pause: round 1800' run "1000-1700"
q "999 0|1060 0"; check takes-it-sixty-rounds-late 0 '^Round 1060\. Checking whether the command may run' run "1000-2000"
q "999 0|1061 0"; check refuses-it-sixty-one-rounds-late 1 'missed the start of the pause: round 1061' run "1000-2000"
q "999 0|1060 2000"; check counts-the-lag-of-the-log 1 '61[0-9] rounds of the pause are left after the margins' run "1000-1700"   # 1700-1060 = 640 would pass without the lag of 2 s and the 2 s for the clocks

# Г, П and И of the second review (Codex, 20 December): the age of the reading at the moment of the answer, a list that cannot be right, reads that do not stop
q "999 0|1004 0"; check counts-two-seconds-for-the-clocks 1 'no pause of the list is ahead and long enough' run "1000-1650"   # 646 rounds after ours: 640 needed, 9 for the clocks, 4 for the step
q "999 0|1004 0"; check a-reading-held-back-is-old 1 'round 1000 did not come in time' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=2 STALE_MS=1000 SLACK=5 timeout 60 bash wait-for-pause.sh "1000-2000"
q "999 0|1004 0"; check a-reading-held-back-counts-its-time 1 'rounds of the pause are left' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=4 NEED=1 timeout 60 bash wait-for-pause.sh "1000-1022"
q "999 0|1004 0"; check refuses-pauses-that-overlap 1 'do not follow each other' run "1000-2000 1050-2050"
q "999 0|1004 0"; check takes-pauses-that-share-an-end 0 '^Round 1004\. Checking whether the command may run' run "500-1000 1000-2000"
q "999 0"; check refuses-a-list-of-another-network 1 'further than a schedule is ever known' w timeout 10 bash wait-for-pause.sh "131601362-131602431"
q "999 0|999 0 0 7 1"; rm -f "$T/q.deaf"; check a-read-deaf-to-TERM-is-killed 1 'round 1000 did not come in time' w READ_S=1 SLACK=1 timeout 60 bash wait-for-pause.sh "1000-2000"
[ "$took" -lt 6 ] || { echo "FAIL a-read-deaf-to-TERM-is-killed: took $took s"; bad=$((bad + 1)); }
(( took < 9 )) && sleep $(( 9 - took )); [ ! -e "$T/q.deaf" ] || { echo "FAIL a-read-deaf-to-TERM-is-killed: the journalctl lived on after the script"; bad=$((bad + 1)); }
for v in READ_S=0 STALE_MS=0 SLACK=x SLACK=08 SLACK=010; do q "999 0|1004 0"; check "refuses-$v" 1 'small whole numbers' w env "$v" timeout 60 bash wait-for-pause.sh "1000-2000"; done

# № 1 and № 6 of the third review (Codex, 20 December): the last check after everything that can wait, one argument, both ends of the pair
q "999 0|1004 0"; check a-parse-that-hangs-is-cut-off 1 'round 1000 did not come in time' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=30 READ_S=2 SLACK=1 timeout 60 bash wait-for-pause.sh "1000-2000"
[ "$took" -lt 20 ] || { echo "FAIL a-parse-that-hangs-is-cut-off: took $took s"; bad=$((bad + 1)); }
# 2.6 of the fourth review: a python3 deaf to TERM keeps the output of the read open; the kill after -k ends it
q "999 0|1004 0"; check a-parse-deaf-to-TERM-is-killed 1 'round 1000 did not come in time' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=30 PYDEAF=1 READ_S=1 SLACK=1 timeout 60 bash wait-for-pause.sh "1000-2000"
[ "$took" -lt 6 ] || { echo "FAIL a-parse-deaf-to-TERM-is-killed: took $took s"; bad=$((bad + 1)); }
q "999 3000|1004 0"; check takes-a-first-reading-three-seconds-old 0 'after round 1000, ;; ^Round 1004\. Checking whether the command may run' run "1000-2000"
check refuses-two-arguments 1 'as one argument, in quotes' run "1000-2000" "1050-2050"
q "999 0"; check refuses-a-pair-that-ends-too-far 1 'further than a schedule is ever known' run "1000-131601362"
q "999 0"; check takes-a-pair-that-ends-60000-rounds-ahead 1 'round 1000 did not come in time' w SLACK=1 timeout 60 bash wait-for-pause.sh "1000-60999"
q "999 0"; check refuses-a-pair-that-ends-60001-rounds-ahead 1 'further than a schedule is ever known' run "1000-61000"
# the edge of the choice: 640 rounds for NEED, 4 after our block, 9 for the clocks and 4 for the step (Codex tried 652, 653 and 654 before the step)
q "999 0|1704 0"; check skips-a-pause-one-round-too-short 0 '^Skipping 1000-1656 ;; ^Round 1704\. Checking whether the command may run' run "1000-1656 1700-2600"
q "999 0|1004 0"; check takes-a-pause-just-long-enough 0 '^Round 1004\. Checking whether the command may run' run "1000-1657"
q "999 0|1004 400"; check refuses-it-with-a-block-older-than-a-quarter-second 1 '63[0-9] rounds of the pause are left after the margins' run "1000-1657"
q "999 0|1004 260"; check takes-one-round-more-with-that-block 0 '^Round 1004\. Checking whether the command may run' run "1000-1658"
# Ctrl-S in a terminal holds the line that the script writes when the pause starts: the time it is held counts in the last check, and
# the command after && runs only if the block is still fresh and NEED still fits
cat > "$T/tty.py" <<'PY'
import os, pty, sys, time
stop, pair, mark, made, second = float(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
pid, fd = pty.fork()
if pid == 0: os.execvp("bash", ["bash", "-c", "stty ixon; bash wait-for-pause.sh '%s' && touch '%s'" % (pair, mark)])
out = b""
while b" s. NEED=160 s." not in out: out += os.read(fd, 4096)
os.write(fd, b"\x13")                                                   # Ctrl-S, then Ctrl-Q `stop` seconds after the stamp of the second round is made
for _ in range(600):
    if os.path.exists(made) and second in open(made).read().split(): break
    time.sleep(0.05)
time.sleep(stop); os.write(fd, b"\x11")
while True:
    try: c = os.read(fd, 4096)
    except OSError: break
    if not c: break
    out += c
_, st = os.waitpid(pid, 0)
print(out.decode(errors="replace").replace("\r", "")); sys.exit(os.waitstatus_to_exitcode(st))
PY
q "999 0|1004 0 0 1"; rm -f "$T/mark"; check a-terminal-held-7-s-gives-no-start 1 'no longer fresh' w timeout 60 python3 -I "$T/tty.py" 7 1000-1700 "$T/mark" "$T/q.made" 1004
[ ! -e "$T/mark" ] || { echo "FAIL a-terminal-held-7-s: the command after && ran"; bad=$((bad + 1)); }
q "999 0|1004 0 0 1"; rm -f "$T/mark"; check a-terminal-held-half-a-second-still-starts 0 'Checking whether the command may run' w timeout 60 python3 -I "$T/tty.py" 0.5 1000-1700 "$T/mark" "$T/q.made" 1004
[ -e "$T/mark" ] || { echo "FAIL a-terminal-held-half-a-second: the command after && did not run"; bad=$((bad + 1)); }
# 2.6 of the fourth review: held while the block is still fresh, the last check alone stops it. The time runs out (SLACK=3, held 5 s);
# what is left of the pause runs out (1000-1660 fits with a block younger than a second, held 3 s it is two seconds old)
q "999 0|1004 0 0 1"; rm -f "$T/mark"; check a-terminal-held-past-the-time-gives-no-start 1 'round 1000 did not come in time' w SLACK=3 STALE_MS=8000 timeout 60 python3 -I "$T/tty.py" 5 1000-2000 "$T/mark" "$T/q.made" 1004
[ ! -e "$T/mark" ] || { echo "FAIL a-terminal-held-past-the-time: the command after && ran"; bad=$((bad + 1)); }
q "999 0|1004 0 0 1"; rm -f "$T/mark"; check a-terminal-held-3-s-leaves-too-little-of-the-pause 1 'rounds of the pause are left' w timeout 60 python3 -I "$T/tty.py" 3 1000-1660 "$T/mark" "$T/q.made" 1004
[ ! -e "$T/mark" ] || { echo "FAIL a-terminal-held-3-s-leaves-too-little: the command after && ran"; bad=$((bad + 1)); }
q "999 0|1004 0 0 1"; rm -f "$T/mark"; check a-terminal-held-half-a-second-takes-1000-1660 0 'Checking whether the command may run' w timeout 60 python3 -I "$T/tty.py" 0.5 1000-1660 "$T/mark" "$T/q.made" 1004
[ -e "$T/mark" ] || { echo "FAIL a-terminal-held-half-a-second-takes-1000-1660: the command after && did not run"; bad=$((bad + 1)); }

# what it refuses to read
check refuses-a-pair-the-wrong-way-round 1 'first round is not before the second' run "1000-999"
check refuses-a-pair-of-one-round 1 'first round is not before the second' run "1000-1000"
check refuses-leading-zeros 1 'give the list of pauses' run "01000-2000"
check refuses-other-text 1 'give the list of pauses' run "1000-2000; rm x"
check refuses-an-empty-list 1 'give the list of pauses' run ""
check an-empty-argument-is-not-the-old-list 1 'give the list of pauses' w PAUSES=1000-2000 timeout 60 bash wait-for-pause.sh ""
q "999 0|1004 0"; check without-an-argument-takes-PAUSES 0 '^Round 1004\. Checking whether the command may run' w PAUSES=1000-2000 timeout 60 bash wait-for-pause.sh
for n in 0 abc 10000 -5; do check "refuses-NEED=$n" 1 'NEED is the number of seconds' w NEED=$n timeout 60 bash wait-for-pause.sh "1000-2000"; done

# when the log cannot be trusted
q "999 -60000"; check a-block-from-the-future-is-not-fresh 1 'no fresh round in the log' run "1000-2000"
q "999 -1000|1004 -1000"; check a-clock-a-second-behind-is-fine 0 '^Round 1004\. Checking whether the command may run' run "1000-2000"
q "999 60000"; check an-old-block-is-not-fresh 1 'no fresh round in the log' run "1000-2000"
q "999 0 1|1004 0 1"; check a-failed-read-is-no-reading 1 'no fresh round in the log' run "1000-2000"
q "999 0|1004 0"; check needs-no-date-command 0 '^Round 1004\. Checking whether the command may run' env Q="$T/q" PATH="$T/d:$T/bin:$PATH" TMUX=x timeout 60 bash wait-for-pause.sh "1000-2000"
[ "$took" -lt 10 ] || { echo "FAIL needs-no-date-command: took $took s"; bad=$((bad + 1)); }
q "999 0|1004 0"; check refuses-a-bash-without-its-clock 1 'bash 5 or later is needed' w BASH_ENV="$T/bash4" timeout 60 bash wait-for-pause.sh "1000-2000"
q "999 0|999 0 0 30"; check a-read-that-hangs-is-cut-off 1 'round 1000 did not come in time' w READ_S=2 SLACK=1 timeout 60 bash wait-for-pause.sh "1000-2000"
[ "$took" -lt 20 ] || { echo "FAIL a-read-that-hangs-is-cut-off: took $took s"; bad=$((bad + 1)); }
q "999 0|1004 0 0 4"; check no-start-after-the-time-is-up 1 'round 1000 did not come in time' w SLACK=1 timeout 60 bash wait-for-pause.sh "1000-2000"

# 2.7 of the fifth review (Codex, 21 December): the line before the last check promises nothing, a refusal says what is left after the
# margins, and the age of a block is counted up from microseconds
q "999 0|1022 0"; check past-the-end-it-checks-and-refuses 1 '^Round 1022\. Checking whether the command may run\.$ ;; round 1022: 0 rounds of the pause are left after the margins' w NEED=1 timeout 60 bash wait-for-pause.sh "1000-1021"
# 250.9 and 250.1 ms are 251 (250.1 is 250 when counted down or rounded), and 250.0 ms is 250
got=$(bash -c 'eval "$(grep "^young() " wait-for-pause.sh)"; AHEAD_MS=2000; STALE_MS=5000; unset EPOCHREALTIME; for t in 1000.250900 1000.250100 1000.250000; do EPOCHREALTIME=$t; young 1000000; printf "%s %s;" "$?" "$ms"; done')
if [ "$got" = "0 251;0 251;0 250;" ]; then echo "ok   the-age-of-a-block-counts-up-from-microseconds"; else echo "FAIL the-age-of-a-block-counts-up-from-microseconds: $got, not 0 251;0 251;0 250;"; bad=$((bad + 1)); fi
# a read that works and finds nothing (1.3 of the fourth review, 1.2.5 of the fifth): one line, and a refusal
q "none"; out=$(run "1000-2000" 2>&1); code=$?
if [ "$code" = 1 ] && [ "$(wc -l <<<"$out")" = 1 ] && grep -q '^wait-for-pause: no fresh round in the log of monad-ledger-tail' <<<"$out"; then echo "ok   an-empty-log-gives-one-line-and-a-refusal"
else echo "FAIL an-empty-log-gives-one-line-and-a-refusal: exit $code"; sed 's/^/     /' <<<"$out"; bad=$((bad + 1)); fi

# Ctrl-C or a closed connection while it waits: the command after && does not run
q "999 0"; rm -f "$T/next" "$T/out"
( w timeout 60 bash wait-for-pause.sh "5000-6000" > "$T/out" 2>&1 && touch "$T/next" ) & p=$!
for _ in $(seq 50); do grep -q 'min left' "$T/out" 2>/dev/null && break; sleep 0.2; done
if grep -q 'min left' "$T/out"; then pkill -TERM -P $p -f wait-for-pause.sh; wait $p; sleep 0.5
  if [ -e "$T/next" ]; then echo "FAIL an-interrupted-wait-runs-the-next-command"; bad=$((bad + 1)); else echo "ok   an-interrupted-wait-does-not-run-the-next-command"; fi
else echo "FAIL an-interrupted-wait: it never started to wait"; sed 's/^/     /' "$T/out"; bad=$((bad + 1)); kill $p; fi

# 2.8 of the sixth review (Codex, 21 December): the newest round of the log is the highest that can be read, whatever its stamp. A stamp
# that is not digits in a string, or two stamps of that round, give no round at all, never an older one: here 1061, and 1060 before it
q "999 0|1061 0 0 0 0 num"; check the-newest-round-with-its-stamp-a-number-gives-no-round 1 'round 1000 did not come in time' w SLACK=3 timeout 60 bash wait-for-pause.sh "1000-2000"
q "999 0|1061 0 0 0 0 null"; check the-newest-round-without-a-stamp-gives-no-round 1 'round 1000 did not come in time' w SLACK=3 timeout 60 bash wait-for-pause.sh "1000-2000"
q "999 0|1061 0 0 0 0 int"; check a-round-that-is-a-number-counts 1 'missed the start of the pause: round 1061' run "1000-2000"
q "999 0|1004 0 0 0 0 twice"; check the-newest-round-with-two-stamps-gives-no-round 1 'round 1000 did not come in time' w SLACK=3 timeout 60 bash wait-for-pause.sh "1000-2000"
# a stamp ahead is held to 2000 ms in microseconds, before any rounding: 2000.9 ms ahead is refused, 2000.0 ms is taken
got=$(bash -c 'eval "$(grep "^young() " wait-for-pause.sh)"; AHEAD_MS=2000; STALE_MS=5000; unset EPOCHREALTIME; for t in 999.999100 1000.000000; do EPOCHREALTIME=$t; ms=x; young 1002000; printf "%s %s;" "$?" "$ms"; done')
if [ "$got" = "1 x;0 -2000;" ]; then echo "ok   a-stamp-2000.9-ms-ahead-is-refused"; else echo "FAIL a-stamp-2000.9-ms-ahead-is-refused: $got, not 1 x;0 -2000;"; bad=$((bad + 1)); fi
# 2.9 of the sixth review: the whole script with its clock held, the newest block 250000, 250001 and 250900 us old. Of 1000-1657, 640
# rounds are left after the margins when the block is 250 ms old, 639 from 250.001 ms on
for a in "250000 0 ^Round 1004\. Checking whether the command may run" "250001 1 round 1004: 639 rounds of the pause are left after the margins" "250900 1 round 1004: 639 rounds of the pause are left after the margins"; do
  read -r us code pat <<<"$a"; printf 'unset EPOCHREALTIME; EPOCHREALTIME=1800000000.%s\n' "$us" > "$T/clock"
  q "999 =1800000000000|1004 =1800000000000"; check "a-held-clock-$us-us-old" "$code" "$pat" w BASH_ENV="$T/clock" timeout 60 bash wait-for-pause.sh "1000-1657"
done
# the last check reads the clock of the machine itself: the part of the script from the line that promises nothing on, with an uptime_s
# that says the time is up, refuses, though everything before it was in time
cat > "$T/last.sh" <<'L'
eval "$(grep -E '^(die|young)\(\) ' wait-for-pause.sh)"
uptime_s() { up=1000; }
AHEAD_MS=2000; FAST_MS=250; HANDOFF=4; STALE_MS=5000; NEED=160; need=640
up=0; end=100; from=1000; now=1004; to=2000; stamp=$(( ${EPOCHREALTIME/[.,]/} / 1000 ))
eval "$(sed -n '/Checking whether the command may run\."$/,/^exit 0$/p' wait-for-pause.sh)"
L
check the-last-check-reads-the-clock-itself 1 'round 1000 did not come in time' bash "$T/last.sh"
# a read of /proc/uptime that fails ends the script in uptime_s itself
cat > "$T/up.sh" <<'U'
eval "$(grep -E '^die\(\) ' wait-for-pause.sh)"; eval "$(grep -E '^uptime_s\(\) ' wait-for-pause.sh | sed 's#< /proc/uptime#< /nonexistent/uptime#')"
uptime_s; echo "it went on"
U
check uptime_s-ends-the-script-when-it-cannot-read 1 '^wait-for-pause: cannot read /proc/uptime$' bash "$T/up.sh"

# 2.9 of the seventh review (Codex, 21 December): a round in another form, or a line that gives a key twice, leaves the read without a
# round, never with the round before it. 1060 is right and fresh, 1061 comes in a form that the script does not read; 1004 has two stamps
# in its one line
for form in float exp long; do
  q "999 0|1061 0 0 0 0 $form"; check "a-round-in-another-form-is-no-round-$form" 1 'round 1000 did not come in time' w SLACK=5 timeout 60 bash wait-for-pause.sh "1000-2000"
done
q "999 0|1004 0 0 0 0 dupkey"; check a-line-with-a-key-twice-is-no-round 1 'round 1000 did not come in time' w SLACK=5 timeout 60 bash wait-for-pause.sh "1000-2000"
# NEWEST alone, on the lines given: what it prints, in brackets. Remainder 8: nothing when the newest round has no stamp that can be read,
# or two stamps (the script failed on "1004 None" or on two stamps, but with an error of bash); 2.9: nothing for a round in another form,
# or a key twice in any line
NEWEST_PY=$(sed -n "/^read -r -d '' NEWEST <<'PY'\$/,/^PY\$/{//!p}" wait-for-pause.sh)
nw() { local o; o=$(printf '%s\n' "$@" | python3 -I -c "$NEWEST_PY"); echo "NEWEST:[$o]"; }
pb() { printf '{"fields":{"message":"proposed_block","round":%s,"block_ts_ms":%s}}' "$1" "$2"; }       # round and stamp as JSON
old=$(pb '"1003"' '"1699999999700"'); T='"1700000000000"'
check newest-reads-digits-in-a-string 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" "$(pb '"1004"' "$T")"
check newest-reads-a-whole-json-number 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" "$(pb 1004 "$T")"
check newest-reads-15-digits 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" "$(pb '"000000000001004"' "$T")"
check newest-a-proposed-block-without-a-round-does-not-count 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" '{"fields":{"message":"proposed_block"}}' "$(pb '"1004"' "$T")"
check newest-no-stamp-that-can-be-read 0 '^NEWEST:\[\]$' nw "$old" "$(pb '"1004"' null)"
check newest-two-stamps 0 '^NEWEST:\[\]$' nw "$old" "$(pb '"1004"' "$T")" "$(pb '"1004"' '"1699999991000"')"
for r in 1004.0 1.004e3 '"0000000000001004"' 1000000000000000 true null '"1004 "' -1004; do
  check "newest-a-round-in-another-form-$r" 0 '^NEWEST:\[\]$' nw "$old" "$(pb "$r" "$T")"
done
check newest-a-key-twice-in-the-newest-line 0 '^NEWEST:\[\]$' nw "$old" '{"fields":{"message":"proposed_block","round":"1004","block_ts_ms":"1699999999500","block_ts_ms":"1700000000000"}}'
check newest-a-key-twice-in-another-line 0 '^NEWEST:\[\]$' nw '{"fields":{"message":"other","note":1,"note":2}}' "$old" "$(pb '"1004"' "$T")"
# remainder 9 of the seventh review: young() at its bounds, 5 s old and 2 s ahead, both taken, a microsecond more is not; ms counts up from
# microseconds, and towards zero below zero
yg() { bash -c 'unset EPOCHREALTIME; EPOCHREALTIME=$1 STALE_MS=5000 AHEAD_MS=2000; eval "$(grep "^young() " wait-for-pause.sh)"; young "$2" && echo "fresh $ms"' _ "$@"; }
check young-4999999-us-old 0 '^fresh 5000$' yg 1700000004.999999 1700000000000
check young-5000000-us-old 0 '^fresh 5000$' yg 1700000005.000000 1700000000000
check young-5000001-us-old 1 '' yg 1700000005.000001 1700000000000
check young-1999999-us-ahead 0 '^fresh -1999$' yg 1699999998.000001 1700000000000
check young-2000000-us-ahead 0 '^fresh -2000$' yg 1699999998.000000 1700000000000
check young-2000001-us-ahead 1 '' yg 1699999997.999999 1700000000000

# ---- the tenth and the eleventh review (Codex, 22 December): the commands of the README, the restart and the upgrade, and the form of the upgrade on
# the page, pasted as they stand, with a pretend log and with a pretend systemctl and a pretend upgrade that only say that they ran. A letter left at
# the prompt from before sticks to the front of what is pasted. Where a line set a variable first, "yNEED=300" left the 160 of the script in force and
# "yPAUSES=..." the list of before, of another validator. Now one line holds both, NEED behind env, under a comment: the letter breaks the line, or
# the comment and nothing else. The shell has such a list from before. The block has a folder of its own: $T is a stamp by now
D=$(mktemp -d) && [ -n "$D" ] && [ -d "$D" ] && mkdir "$D/bin" && cp wait-for-pause.sh "$D/" || { echo "cannot make a temporary folder"; exit 1; }
trap 'rm -rf -- "$D"' EXIT
cat > "$D/bin/journalctl" <<'J'
#!/bin/bash
sleep "${NAP:-0}"; echo >> "$Q"; r=$((FIRST + ${JUMP:-4})); [ "$(wc -l < "$Q")" -gt "${HOLD:-1}" ] || r=$((FIRST - 1))
printf '{"fields":{"message":"proposed_block","round":"%s","block_ts_ms":"%s"}}\n' "$r" "$(date +%s%3N)"
J
printf '#!/bin/bash\necho "ran: systemctl $*"\n' > "$D/bin/systemctl"; printf 'echo "ran: my-upgrade.sh"\n' > "$D/my-upgrade.sh"; chmod +x "$D/bin/journalctl" "$D/bin/systemctl"
commands() { awk -v n="$1" '/^```bash$/ { i++; on = 1; next } /^```$/ { on = 0 } on && i == n' README.md; }                  # the n-th block of them
part() { sed -nE "s/^.*env NEED=([0-9]+) bash wait-for-pause\\.sh \"([^\"]*)\" && .*\$/\\$2/p" <<<"$1"; }                            # 1 its NEED, 2 its list
pasted() {  # what is pasted, and your last round before its first pause: what comes out, how many commands ran, the exit
  local out code; : > "$D/calls"
  out=$(cd "$D" && env -u NEED Q="$D/calls" FIRST="$2" PAUSES="$2-$(($2 + 3000))" PATH="$D/bin:$PATH" TMUX=x timeout 60 bash -c "$1" 2>&1); code=$?
  printf '%s\ncommands: %s, exit %s\n' "$out" "$(grep -c '^ran: ' <<<"$out")" "$code"
}
restart=$(commands 1); upgrade=$(commands 2); form=$(sed -nE 's/^ *<pre>(\{ env NEED=.*)<\/pre>$/\1/p' index.html | sed 's/&amp;/\&/g')
for what in restart upgrade; do
  text=${!what}; line=$(tail -n 1 <<<"$text"); pair=$(part "$line" 2 | grep -oE '^[0-9]+-[0-9]+'); pair=${pair:-1000-1001}; first=${pair%-*}; long=$(( (${pair#*-} - first) * 3 / 10 ))
  [ "$what" = restart ] && ran='systemctl restart monad-bft monad-execution monad-rpc' || ran='my-upgrade\.sh'
  right="^Round .* starts after round $first, .* lasts about $long s\\. NEED=$(part "$line" 1) s\\. ;; ^ran: $ran\$ ;; ^commands: 1, exit 0\$"
  check "readme-the-$what" 0 "$right" pasted "$text" "$first"
  check "readme-a-letter-before-the-$what" 0 "$right" pasted "y$text" "$first"
  check "readme-a-letter-before-the-line-of-the-$what" 0 '^commands: 0, exit 2$' pasted "y$line" "$first"
done
check page-the-form-of-the-upgrade-is-refused 0 'give the list of pauses ;; ^commands: 0, exit 1$' pasted "$form" 1000

# A paste can lose a part, or come again over what was left of it at the prompt. Every start and every end that can be lost, character by character, and
# the whole text after every part of it, go to an interactive bash that has a script beside it which only says that it waited, and with what, and returns 1: so
# whatever else runs has run without a wait. Without the braces around the command the last part of it did, and an upgrade lost its NEED and got 160
mkdir "$D/lost" && printf 'echo "waited: NEED=${NEED:-none} $1"; exit 1\n' > "$D/lost/wait-for-pause.sh" && cp "$D/my-upgrade.sh" "$D/lost/"
lost() {
  local text=$1 i t out all=0 waited=0 right
  right="waited: NEED=$(part "$(tail -n 1 <<<"$text")" 1) $(part "$(tail -n 1 <<<"$text")" 2)"
  for ((i = 0; i <= ${#text}; i++)); do for t in "${text:i}" "${text:0:i}" "${text:0:i}$text"; do
    out=$(cd "$D/lost" && env -u NEED PATH="$D/bin:$PATH" bash --norc -i <<<"$t" 2>/dev/null | grep -E '^(ran|waited): '); all=$((all + 1))
    if [ "$out" = "$right" ]; then waited=$((waited + 1)); elif [ -n "$out" ]; then printf 'pasted: %s\n%s\n' "$t" "$out"; return 1; fi
  done; done
  echo "$all pastes, nothing ran without a wait, $waited waited as they should"
}
for what in restart upgrade; do check "readme-the-$what-with-a-part-lost" 0 '^[0-9]+ pastes, nothing ran without a wait, [1-9][0-9]* waited as they should$' lost "${!what}"; done

# ---- the walk through the whole path after the eleventh review (22 December): a copy of the script that is not whole. The command after && waits for
# nothing but an exit 0, and that is what bash gives at the end of a file cut short: without the braces, half of all cuts let the command run at once.
# With them only an empty file and the first line alone do, and those give no answer to the try without a list that the steps ask for
alone() { env -u NEED -u PAUSES Q="$D/calls" PATH="$D/bin:$PATH" TMUX=x "$@"; }                                                 # with the pretend log of this block
cuts() {  # every cut after a line from the second on, and one in every 97 bytes after them: none may return 0
  local k n b; : > "$D/calls"; n=$(wc -l < wait-for-pause.sh); b=$(wc -c < wait-for-pause.sh)
  for ((k = 2; k < n; k++)); do head -n "$k" wait-for-pause.sh > "$D/cut.sh"; ! alone FIRST=1000 HOLD=1000000 timeout 5 bash "$D/cut.sh" 1000-3000 > /dev/null 2>&1 || { echo "cut after line $k it returns 0"; return 1; }; done
  for ((k = $(head -n 2 wait-for-pause.sh | wc -c); k < b - 1; k += 97)); do head -c "$k" wait-for-pause.sh > "$D/cut.sh"; ! alone FIRST=1000 HOLD=1000000 timeout 5 bash "$D/cut.sh" 1000-3000 > /dev/null 2>&1 || { echo "cut after byte $k it returns 0"; return 1; }; done
  echo "none of the cuts returns 0"
}
check a-copy-cut-short-runs-nothing 0 '^none of the cuts returns 0$' cuts
check a-whole-copy-tried-without-a-list-answers 1 '^wait-for-pause: give the list of pauses' env -u PAUSES bash wait-for-pause.sh
# the file is written over in place while the script waits, as scp does it, by one with a shorter header; then the log jumps to 400 rounds into the pause
over() {
  cp wait-for-pause.sh "$D/over.sh"; : > "$D/calls"; : > "$D/over.out"
  ( cd "$D" && alone FIRST=1000 HOLD=4 JUMP=400 timeout 60 bash -c 'bash over.sh 1000-2000 && echo "ran: the command"; echo "exit $?"' > "$D/over.out" 2>&1 ) &
  for _ in $(seq 100); do grep -q 'NEED=160 s\.' "$D/over.out" && break; sleep .05; done
  { head -n 1 wait-for-pause.sh; tail -c +"$1" wait-for-pause.sh; } > "$D/over.sh"; wait $!; cat "$D/over.out"
}
for less in 1400 1700 2000; do check "a-file-written-over-changes-no-wait-$less" 0 'missed the start of the pause: round 1400 ;; ^exit 1$' over $less; done

# 1 of the eleventh review: a key goes to what runs on the terminal when it arrives, and that can be the upgrade. The commands of the README in an
# interactive bash on a terminal of its own; the key goes in so many seconds after the script said that it waits, or after the upgrade stopped the node
cat > "$D/keys.py" <<'K'
import os, pty, select, signal, sys, time
text, mark, after, key = sys.argv[1:]; pid, fd = pty.fork(); seen = b""
if pid == 0: os.execvp("bash", ["bash", "--noprofile", "--norc", "-i"])
def pump(seconds, until=None):                                      # reads what the terminal shows for so long, or until it shows this
    global seen
    end = time.monotonic() + seconds
    while time.monotonic() < end and not (until and until in seen):
        if select.select([fd], [], [], .05)[0]:
            try: seen += os.read(fd, 65536)
            except OSError: return
pump(10, b"$ "); os.write(fd, text.encode() + b"\n"); pump(20, mark.encode()); pump(float(after)); os.write(fd, {"Ctrl-C": b"\x03", "Ctrl-Z": b"\x1a"}[key]); pump(6); os.kill(pid, signal.SIGKILL)
print(seen.decode(errors="replace").replace("\r", ""))
K
printf 'echo "ran: stop"; sleep 2; echo "ran: start"\n' > "$D/my-upgrade.sh"
pressed() {  # the text, its first round, how many reads give the round before it, the seconds of a read, then the mark, the seconds after it, the key
  local out; : > "$D/calls"; out=$(cd "$D" && alone FIRST="$2" HOLD="$3" NAP="$4" PS1='$ ' TERM=dumb timeout 60 python3 -I keys.py "$1" "$5" "$6" "$7" 2>&1)
  printf '%s\ncommands: %s\n' "$out" "$(grep -c 'ran: ' <<<"$out")"
}
of() { local l; l=$(part "$(tail -n 1 <<<"$1")" 2); echo "${l%%-*}"; }                                                          # the first round of the list in it
check ctrl-c-in-the-wait-and-no-command-runs 0 '\^C ;; ^commands: 0$' pressed "$restart" "$(of "$restart")" 4 0 ' s. NEED=160 s.' 1.5 Ctrl-C
check ctrl-c-in-a-read-of-the-log-and-no-command-runs 0 '\^C ;; ^commands: 0$' pressed "$restart" "$(of "$restart")" 4 0.8 ' s. NEED=160 s.' 1.2 Ctrl-C
check a-late-ctrl-c-does-not-cut-the-upgrade 0 '^ran: stop$ ;; \^C ;; ran: start$ ;; ^commands: 2$' pressed "$upgrade" "$(of "$upgrade")" 1 0 'ran: stop' 0.5 Ctrl-C
check a-late-ctrl-z-does-not-hold-the-upgrade 0 '^ran: stop$ ;; \^Z ;; ran: start$ ;; ^commands: 2$' pressed "$upgrade" "$(of "$upgrade")" 1 0 'ran: stop' 0.5 Ctrl-Z

echo "failed: $bad"; [ "$bad" = 0 ]
