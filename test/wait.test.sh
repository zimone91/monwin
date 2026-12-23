#!/bin/bash
# Tests of wait-for-pause.sh with a pretend log. No Monad machine needed, but Linux: bash test/wait.test.sh. No root needed.
[ "$(uname)" = Linux ] || { echo "test/wait.test.sh needs Linux"; exit 2; }
cd "$(dirname "$0")/.." || exit 1
T=$(mktemp -d) || { echo "cannot make a temporary folder"; exit 1; }
[ -n "$T" ] && [ -d "$T" ] || { echo "cannot make a temporary folder"; exit 1; }
trap 'rm -rf -- "$T"' EXIT
[ -z "${INNER:-}" ] || exit 3                                     # only the first check below runs this file once more
mkdir "$T/bin" "$T/d" "$T/p" "$T/run" || exit 1; bad=0

# The pretend journalctl: each call takes the first line of $Q, "round age_ms exit_code sleep_s deaf form", and keeps the last line for
# good. age_ms =N: the stamp is N itself, for a clock that is held. deaf=1: it does not stop on TERM, and leaves the mark $Q.deaf if it is
# still alive when its sleep ends. form, for the newest block: num, its stamp a JSON number; null, no stamp; int, its round a JSON number;
# twice, a second line of the same round 9 s older; float, exp, long: its round as 1004.0, as 1.004e3, as 16 digits in a string; dupkey,
# two stamps in its one line; bytes, a byte that is no UTF-8 in a line before it. Each round it makes is added to $Q.made, when its stamp is made, and the locale it was given to $Q.loc.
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
  bytes) printf '{"fields":{"message":"other","note":"\xff"}}\n'; line proposed_block "$r" "$ts" ;;
  dupkey) printf '{"fields":{"message":"proposed_block","round":"%s","block_ts_ms":"%s","block_ts_ms":"%s"}}\n' "$r" "$((ts - 500))" "$ts" ;;
  *) line proposed_block "$r" "$ts" ;;
esac
echo "$r" >> "$Q.made"; echo "${LC_ALL:-none}" >> "$Q.loc"
exit "${rc:-0}"
J
printf '#!/bin/bash\nsleep 30\nexit 1\n' > "$T/d/date"      # a date that hangs: the script must not need one
printf 'unset EPOCHREALTIME\n' > "$T/bash4"                       # for BASH_ENV: a bash without the clock of bash 5
# a python3 that is held back PYNAP seconds from its second call on, as a machine under load may hold a process back; PYDEAF=1: deaf to TERM
printf '#!/bin/bash\n[ "${PYDEAF:-0}" = 1 ] && trap "" TERM\nn=$(( $(cat "$Q.n" 2>/dev/null || echo 0) + 1 )); echo $n > "$Q.n"\n[ "$n" -ge 2 ] && sleep "${PYNAP:-0}"\nexec /usr/bin/python3 "$@"\n' > "$T/p/python3"
chmod +x "$T/bin/journalctl" "$T/d/date" "$T/p/python3"
# The script takes NEED, PAUSES and RUN. Most checks below give the list alone: this adds NEED from the environment, or 160, and a command that only leaves a
# mark, and runs the script in a folder of its own, for its log
printf 'cd "%s/run" && exec bash "%s/wait-for-pause.sh" "NEED=${NEED-160}" "PAUSES=$1" "RUN=touch ran"\n' "$T" "$PWD" > "$T/wfp"

q() { tr '|' '\n' <<<"$1" > "$T/q"; rm -f "$T/q.n" "$T/q.made" "$T/q.loc"; }  # the log the next run will see
w() { env Q="$T/q" PATH="$T/bin:$PATH" TMUX=x "$@"; }                # run with the pretend journalctl
check() {                                                           # name, expected exit code, patterns joined by " ;; ", then the command
  local name=$1 want=$2 pats=$3 out code ok=1 pat ran=1; shift 3; rm -f "$T/run/ran"; local t0; t0=$(date +%s)
  out=$("$@" 2>&1); code=$?; took=$(( $(date +%s) - t0 ))
  [ "$code" = "$want" ] || ok=0
  case " $*" in " run "*|*"$T/wfp"*|*"$T/run/ran"*)                 # 0 means that the command ran, anything else that it did not
    [ -e "$T/run/ran" ] && ran=0; (( (want == 0) == (ran == 0) )) || { ok=0; out+=$'\n'"$([ $ran = 0 ] && echo "the command ran" || echo "the command did not run")"; } ;; esac
  while IFS= read -r pat; do [ -z "$pat" ] || grep -qE -- "$pat" <<<"$out" || ok=0; done <<<"${pats// ;; /$'\n'}"
  if [ $ok = 1 ]; then echo "ok   $name"; else echo "FAIL $name: exit $code"; sed 's/^/     /' <<<"$out"; bad=$((bad + 1)); fi
}
run() { w timeout 60 bash "$T/wfp" "$@"; }

# the test itself stops when it has no folder of its own, before it writes anything (with root, an empty folder name meant /bin)
check stops-without-a-temporary-folder 1 'cannot make a temporary folder' env TMPDIR=/nonexistent/monwin INNER=1 bash test/wait.test.sh

# when it runs the command: four rounds after our last block, with NEED seconds of the pause still ahead (NEED=160 s: 640 rounds at 0.25 s)
q "999 0|1000 0|1001 0|1002 0|1003 0|1004 0"; check starts-four-rounds-after-our-block 0 '^Round 1004\. Checking whether the command may run\. What it prints goes to /.*/wait-for-pause\.log\.$' run "1000-2000"
q "999 0|1003 0"; check not-on-our-block-or-the-three-after 1 'round 1000 did not come in time' w SLACK=1 timeout 60 bash "$T/wfp" "1000-2000"
q "999 0|1004 0"; check takes-the-first-pause-ahead 0 'after round 1000, ;; ^Round 1004\. Checking whether the command may run' run "500-900 1000-2000"
q "999 0|1604 0"; check skips-a-pause-shorter-than-NEED 0 '^Skipping 1000-1500: it holds less than NEED=160 s after the margins\.$ ;; ^Round 1604\. Checking whether the command may run' run "1000-1500 1600-2600"
q "999 0"; check refuses-when-no-pause-is-long-enough 1 'no pause of the list is ahead and long enough' run "1000-1500"
q "999 0|1004 0"; check a-smaller-NEED-fits-a-shorter-pause 0 '^Round 1004\. Checking whether the command may run' w NEED=100 timeout 60 bash "$T/wfp" "1000-1500"
q "999 0|1800 0"; check refuses-after-the-end-of-the-pause 1 'missed the start of the pause: round 1800' run "1000-1700"
q "999 0|1060 0"; check takes-it-sixty-rounds-late 0 '^Round 1060\. Checking whether the command may run' run "1000-2000"
q "999 0|1061 0"; check refuses-it-sixty-one-rounds-late 1 'missed the start of the pause: round 1061' run "1000-2000"
q "999 0|1060 2000"; check counts-the-lag-of-the-log 1 '61[0-9] rounds of the pause are left after the margins' run "1000-1700"   # 1700-1060 = 640 would pass without the lag of 2 s and the 2 s for the clocks

# Г, П and И of the second review (Codex, 20 December): the age of the reading at the moment of the answer, a list that cannot be right, reads that do not stop
q "999 0|1004 0"; check counts-two-seconds-for-the-clocks 1 'no pause of the list is ahead and long enough' run "1000-1650"   # 646 rounds after ours: 640 needed, 9 for the clocks, 4 for the step
q "999 0|1004 0"; check a-reading-held-back-is-old 1 'round 1000 did not come in time' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=2 STALE_MS=1000 SLACK=5 timeout 60 bash "$T/wfp" "1000-2000"
q "999 0|1004 0"; check a-reading-held-back-counts-its-time 1 'rounds of the pause are left' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=4 NEED=1 timeout 60 bash "$T/wfp" "1000-1022"
q "999 0|1004 0"; check refuses-pauses-that-overlap 1 'do not follow each other' run "1000-2000 1050-2050"
q "999 0|1004 0"; check takes-pauses-that-share-an-end 0 '^Round 1004\. Checking whether the command may run' run "500-1000 1000-2000"
q "999 0"; check refuses-a-list-of-another-network 1 'further than a schedule is ever known' w timeout 10 bash "$T/wfp" "131601362-131602431"
q "999 0|999 0 0 7 1"; rm -f "$T/q.deaf"; check a-read-deaf-to-TERM-is-killed 1 'round 1000 did not come in time' w READ_S=1 SLACK=1 timeout 60 bash "$T/wfp" "1000-2000"
[ "$took" -lt 6 ] || { echo "FAIL a-read-deaf-to-TERM-is-killed: took $took s"; bad=$((bad + 1)); }
(( took < 9 )) && sleep $(( 9 - took )); [ ! -e "$T/q.deaf" ] || { echo "FAIL a-read-deaf-to-TERM-is-killed: the journalctl lived on after the script"; bad=$((bad + 1)); }
for v in READ_S=0 STALE_MS=0 SLACK=x SLACK=08 SLACK=010; do q "999 0|1004 0"; check "refuses-$v" 1 'small whole numbers' w env "$v" timeout 60 bash "$T/wfp" "1000-2000"; done

# № 1 and № 6 of the third review (Codex, 20 December): the last check after everything that can wait, one argument, both ends of the pair
q "999 0|1004 0"; check a-parse-that-hangs-is-cut-off 1 'round 1000 did not come in time' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=30 READ_S=2 SLACK=1 timeout 60 bash "$T/wfp" "1000-2000"
[ "$took" -lt 20 ] || { echo "FAIL a-parse-that-hangs-is-cut-off: took $took s"; bad=$((bad + 1)); }
# 2.6 of the fourth review: a python3 deaf to TERM keeps the output of the read open; the kill after -k ends it
q "999 0|1004 0"; check a-parse-deaf-to-TERM-is-killed 1 'round 1000 did not come in time' env Q="$T/q" PATH="$T/p:$T/bin:$PATH" TMUX=x PYNAP=30 PYDEAF=1 READ_S=1 SLACK=1 timeout 60 bash "$T/wfp" "1000-2000"
[ "$took" -lt 6 ] || { echo "FAIL a-parse-deaf-to-TERM-is-killed: took $took s"; bad=$((bad + 1)); }
q "999 3000|1004 0"; check takes-a-first-reading-three-seconds-old 0 'after round 1000, ;; ^Round 1004\. Checking whether the command may run' run "1000-2000"
q "999 0"; check refuses-a-pair-that-ends-too-far 1 'further than a schedule is ever known' run "1000-131601362"
q "999 0"; check takes-a-pair-that-ends-60000-rounds-ahead 1 'round 1000 did not come in time' w SLACK=1 timeout 60 bash "$T/wfp" "1000-60999"
q "999 0"; check refuses-a-pair-that-ends-60001-rounds-ahead 1 'further than a schedule is ever known' run "1000-61000"
# the edge of the choice: 640 rounds for NEED, 4 after our block, 9 for the clocks and 4 for the step (Codex tried 652, 653 and 654 before the step)
q "999 0|1704 0"; check skips-a-pause-one-round-too-short 0 '^Skipping 1000-1656 ;; ^Round 1704\. Checking whether the command may run' run "1000-1656 1700-2600"
q "999 0|1004 0"; check takes-a-pause-just-long-enough 0 '^Round 1004\. Checking whether the command may run' run "1000-1657"
q "999 0|1004 400"; check refuses-it-with-a-block-older-than-a-quarter-second 1 '63[0-9] rounds of the pause are left after the margins' run "1000-1657"
q "999 0|1004 260"; check takes-one-round-more-with-that-block 0 '^Round 1004\. Checking whether the command may run' run "1000-1658"
# Ctrl-S in a terminal holds the line that the script writes when the pause starts: the time it is held counts in the last check, and
# the command runs only if the block is still fresh and NEED still fits
cat > "$T/tty.py" <<'PY'
import os, pty, sys, time
stop, pair, wfp, made, second = float(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
pid, fd = pty.fork()
if pid == 0: os.execvp("bash", ["bash", "-c", "stty ixon; bash '%s' '%s'" % (wfp, pair)])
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
q "999 0|1004 0 0 1"; check a-terminal-held-7-s-gives-no-start 1 'no longer fresh' w timeout 60 python3 -I "$T/tty.py" 7 1000-1700 "$T/wfp" "$T/q.made" 1004
q "999 0|1004 0 0 1"; check a-terminal-held-half-a-second-still-starts 0 'Checking whether the command may run' w timeout 60 python3 -I "$T/tty.py" 0.5 1000-1700 "$T/wfp" "$T/q.made" 1004
# 2.6 of the fourth review: held while the block is still fresh, the last check alone stops it. The time runs out (SLACK=3, held 5 s);
# what is left of the pause runs out (1000-1660 fits with a block younger than a second, held 3 s it is two seconds old)
q "999 0|1004 0 0 1"; check a-terminal-held-past-the-time-gives-no-start 1 'round 1000 did not come in time' w SLACK=3 STALE_MS=8000 timeout 60 python3 -I "$T/tty.py" 5 1000-2000 "$T/wfp" "$T/q.made" 1004
q "999 0|1004 0 0 1"; check a-terminal-held-3-s-leaves-too-little-of-the-pause 1 'rounds of the pause are left' w timeout 60 python3 -I "$T/tty.py" 3 1000-1660 "$T/wfp" "$T/q.made" 1004
q "999 0|1004 0 0 1"; check a-terminal-held-half-a-second-takes-1000-1660 0 'Checking whether the command may run' w timeout 60 python3 -I "$T/tty.py" 0.5 1000-1660 "$T/wfp" "$T/q.made" 1004

# what it refuses to read
check refuses-a-pair-the-wrong-way-round 1 'first round is not before the second' run "1000-999"
check refuses-a-pair-of-one-round 1 'first round is not before the second' run "1000-1000"
check refuses-leading-zeros 1 'give the list of pauses' run "01000-2000"
check refuses-other-text 1 'give the list of pauses' run "1000-2000; rm x"
check refuses-an-empty-list 1 'give the list of pauses' run ""
check an-empty-argument-is-not-the-old-list 1 'give the list of pauses' w PAUSES=1000-2000 timeout 60 bash "$T/wfp" ""
for n in 0 abc 10000 -5; do check "refuses-NEED=$n" 1 'NEED is the number of seconds' w NEED=$n timeout 60 bash "$T/wfp" "1000-2000"; done

# what the line has to give, by its names and in this order, and nothing of what the shell has from before (after the twelfth and the thirteenth review, Codex,
# 23 December). With NEED at the end, a paste that lost its last sign gave 30 seconds for 300. Nor does a second PAUSES stand in for a NEED that is missing
whole=(NEED=160 PAUSES=1000-2000 "RUN=touch $T/run/ran")
line() { w NEED=160 PAUSES=1000-2000 "RUN=touch $T/run/ran" timeout 60 bash -c 'cd "$1" && shift && exec bash "$@"' _ "$T/run" "$PWD/wait-for-pause.sh" "$@"; }
check takes-nothing-from-the-shell 1 "give NEED, PAUSES and RUN, in this order, for example: bash 'wait-for-pause\.sh' NEED=160 \"PAUSES=131601362-131602431 131604765-131605913\" \"RUN=systemctl restart monad-bft monad-execution monad-rpc\"\$" line
for i in 0 1 2; do less=("${whole[@]}"); unset "less[i]"; check "refuses-a-line-without-${whole[i]%%=*}" 1 'give NEED, PAUSES and RUN' line "${less[@]}"; done
for i in 0 1 2; do more=("${whole[@]}"); more[i]="y${more[i]}"; check "refuses-a-letter-before-${whole[i]%%=*}" 1 'give NEED, PAUSES and RUN' line "${more[@]}"; done
for i in 0 1 2; do for j in 0 1 2; do [ $i = $j ] || { twice=("${whole[@]}"); twice[i]=${whole[j]}; check "refuses-${whole[j]%%=*}-in-the-place-of-${whole[i]%%=*}" 1 'give NEED, PAUSES and RUN' line "${twice[@]}"; }; done; done
for o in '0 2 1' '1 0 2' '1 2 0' '2 0 1' '2 1 0'; do read -r i j k <<<"$o"; check "refuses-the-order-$i$j$k" 1 'in this order' line "${whole[i]}" "${whole[j]}" "${whole[k]}"; done
check refuses-a-list-out-of-its-quotes 1 'give NEED, PAUSES and RUN' line NEED=160 PAUSES=1000-2000 3000-4000 "${whole[2]}"
check refuses-a-command-out-of-its-quotes 1 'give NEED, PAUSES and RUN' line NEED=160 PAUSES=1000-2000 RUN=touch "$T/run/ran"
check refuses-a-line-break-in-the-list 1 'give the list of pauses' line NEED=160 $'PAUSES=1000-2000\n3000-4000' "${whole[2]}"
q "999 0|1004 0"; check takes-the-three-in-their-order 0 "^Your command: touch $T/run/ran\$ ;; ^Round 1004\. Checking whether the command may run\. What it prints goes to $T/run/wait-for-pause\.log\.\$" line "${whole[@]}"
# RUN is plain words: a remark behind # took the last quote of a line that had lost its start, and the rest ran without the check (4 of the thirteenth review)
t="touch $T/run/ran"; for run in '' ' ' " $t" "$t " "touch  $T/run/ran" $'touch\n'"$T/run/ran" "$t"$'\r' "$t # v0.17.1" "$t; true" "$t &" "$t | cat" "$t > x" 'touch $PWD/ran' 'touch `pwd`/ran' "touch '$T/run/ran'" "touch \"$T/run/ran\"" 'touch ~/ran' 'touch *' "($t)" "$t \\" '!x' 'a,b'; do
  check "refuses-the-command-$(printf %q "${run//"$T/run/"/}")" 1 'RUN is your command in plain words' line NEED=160 PAUSES=1000-2000 "RUN=$run"; done
printf 'exit 0\n' > "$T/bin/not-to-run"; for run in 'no-such-program x' 'exit 0' 'A=1 touch x' "$T/run/nothing-here" '-- x' 'not-to-run'; do check "refuses-a-program-that-is-not-there-${run%% *}" 1 "there is no program ${run%% *} here" line NEED=160 PAUSES=1000-2000 "RUN=$run"; done
printf 'command() { [ "${2:-}" != setsid ] && builtin command "$@"; }\n' > "$T/nosetsid"; check refuses-without-setsid 1 'setsid is needed' env BASH_ENV="$T/nosetsid" Q="$T/q" PATH="$T/bin:$PATH" bash "$T/wfp" "1000-2000"
printf 'exit 43\n' > "$T/run/end43.sh"; printf 'sleep 0.5; exit 43\n' > "$T/run/slow43.sh"; printf 'echo out; echo err >&2; umask\n' > "$T/run/says.sh"
q "999 0|1004 0"; check returns-what-the-command-returns 43 'Checking whether' line NEED=160 PAUSES=1000-2000 "RUN=bash end43.sh"
# a file that bash is to run is looked for before the first read and before the script says that it has the whole line: a wrong name shows at once, not hours
# later with 127. In this folder, by its path, and in the PATH, as bash looks for it. It is not looked for again: a file that goes away in the wait gives 127
reads() { cat "$T/q.made" 2>/dev/null | grep -c .; }; mkdir "$T/run/folder" "$T/run/in-both"; echo 'exit 43' | tee "$T/bin/in-the-path" > "$T/bin/in-both"; early() { line NEED=160 PAUSES=1000-2000 "$@"; local c=$?; echo "reads: $(reads)"; return $c; }
for f in ./end34.sh end34.sh "$T/end43.sh" ./folder folder in-both ./end43.sh/x; do q "999 0|1004 0"; check "refuses-a-file-that-is-not-there-${f##*/tmp*/}" 1 "^wait-for-pause: there is no file $f here for bash to run\$ ;; ^reads: 0\$" early "RUN=bash $f"; done
q "999 0|1004 0"; check refuses-bash-without-a-file 1 '^wait-for-pause: there is no file here for bash to run$ ;; ^reads: 0$' early RUN=bash
echo 'exit 43' > "$T/run/closed.sh"; chmod 000 "$T/run/closed.sh"                                                          # root may read any file
[ "$(id -u)" = 0 ] || { q "999 0|1004 0"; check refuses-a-file-that-this-user-may-not-read 1 '^wait-for-pause: there is no file \./closed\.sh here for bash to run$ ;; ^reads: 0$' early 'RUN=bash ./closed.sh'; }
q "999 0|1004 0"; if line NEED=160 PAUSES=1000-2000 'RUN=bash ./end34.sh' 2>&1 | grep -q 'Your command'; then echo "FAIL a-wrong-name-comes-before-Your-command"; bad=$((bad + 1)); else echo "ok   a-wrong-name-comes-before-Your-command"; fi
for f in ./end43.sh "$T/run/end43.sh" in-the-path 'end43.sh ./end34.sh' '-u end43.sh' '+x end43.sh'; do q "999 0|1004 0"; check "takes-the-file-${f##*/tmp*/}" 43 'Checking whether' line NEED=160 PAUSES=1000-2000 "RUN=bash $f"; done
# bash by its path is bash too: with a look only for the word bash every test above stayed green (the lead, 23 December)
q "999 0|1004 0"; check refuses-a-wrong-name-behind-the-path-of-bash 1 '^wait-for-pause: there is no file \./end34\.sh here for bash to run$ ;; ^reads: 0$' early 'RUN=/bin/bash ./end34.sh'
q "999 0|1004 0"; check takes-the-file-behind-the-path-of-bash 43 'Checking whether' line NEED=160 PAUSES=1000-2000 'RUN=/bin/bash ./end43.sh'
gone() { echo 'exit 43' > "$T/run/soon-gone.sh"; (sleep 1.5; rm "$T/run/soon-gone.sh") & line NEED=160 PAUSES=1000-2000 'RUN=bash ./soon-gone.sh'; local c=$?; wait; tail -n 1 "$T/run/wait-for-pause.log"; return $c; }
q "990 0|993 0|996 0|1004 0"; check a-file-that-goes-away-in-the-wait-is-not-looked-for-again 127 '^Your command: bash \./soon-gone\.sh$ ;; soon-gone\.sh: No such file' gone
# a login can bring a locale that this machine does not have. Then every bash that starts gives a warning: the one that starts the script here and the one of the
# script, but not one at every read, once a second
every() { w LC_ALL=xx_XX.UTF-8 timeout 60 bash -c 'cd "$1" && shift && exec bash "$@"' _ "$T/run" "$PWD/wait-for-pause.sh" "${whole[@]}" > "$T/every" 2>&1; local c=$?; echo "$(grep -c 'setlocale: LC_ALL: cannot change locale' "$T/every") warnings, reads: $(reads), locale: $(sort -u "$T/q.loc")"; return $c; }
q "990 0|993 0|996 0|1004 0"; check a-warning-does-not-come-with-every-read 0 '^2 warnings, reads: 4, locale: C$' every
# a byte that is no UTF-8 in another line of the log does not matter, whatever locale the login brings. In the locale of a language python3 stopped at it, and the
# read found no round. Without such a locale on this machine the check runs in C.UTF-8, which never stopped (1 of the list of the sixteenth review)
loc=$(locale -a 2>/dev/null | grep -iE '^[a-z]{2,3}_[A-Z]{2}\.utf-?8$' | head -n 1); q "999 0 0 0 0 bytes|1004 0 0 0 0 bytes"
check a-byte-that-is-no-UTF-8-in-another-line-does-not-matter 0 'Checking whether' w "LC_ALL=${loc:-C.UTF-8}" timeout 60 bash -c 'cd "$1" && shift && exec bash "$@"' _ "$T/run" "$PWD/wait-for-pause.sh" "${whole[@]}"
# its log: a line before the wait, with the time in UTC, then all that the command prints; one run after the other; for its owner only, whatever the umask and
# whatever it was before
rm -f "$T/run/wait-for-pause.log"; echo before > "$T/run/wait-for-pause.log"; chmod 644 "$T/run/wait-for-pause.log"
logs() { umask 022; TZ=Asia/Tokyo line NEED=160 PAUSES=1000-2000 "RUN=bash says.sh" > /dev/null; stat -c 'mode %a' "$T/run/wait-for-pause.log"; date -u 'now %Y-%m-%dT%H'; cat "$T/run/wait-for-pause.log"; }
hour=$(date -u '+%Y-%m-%dT%H'); q "999 0|1004 0"; check the-log-of-the-command 0 "^mode 600\$ ;; ^before\$ ;; ^$hour:[0-9]{2}:[0-9]{2}Z NEED=160 PAUSES=1000-2000 RUN=bash says\.sh\$ ;; ^out\$ ;; ^err\$ ;; ^0022\$" logs
q "999 0|1004 0"; logs > /dev/null 2>&1; if [ "$(grep -c ' NEED=160 ' "$T/run/wait-for-pause.log")" = 2 ]; then echo "ok   a-second-run-goes-under-the-first"; else echo "FAIL a-second-run-goes-under-the-first"; cat "$T/run/wait-for-pause.log"; bad=$((bad + 1)); fi
# the bash in between takes no settings from the environment: a file of BASH_ENV would be read after the last check, and what it does would come before the command
echo 'echo from BASH_ENV >&2' > "$T/env"; between() { : > "$T/run/wait-for-pause.log"; BASH_ENV="$T/env" line NEED=160 PAUSES=1000-2000 "RUN=touch $T/run/ran"; echo "in the log: $(grep -c . "$T/run/wait-for-pause.log")"; [ -e "$T/run/ran" ]; }
q "999 0|1004 0"; check the-bash-in-between-reads-no-settings 0 '^from BASH_ENV$ ;; ^in the log: 1$' between
# a trace that the login passed on ends as the last check begins: what it writes from there on goes to the terminal, and a held one would keep the start
traced() { w SHELLOPTS=braceexpand:hashall:interactive-comments:xtrace timeout 60 bash -c 'cd "$1" && shift && exec bash "$@"' _ "$T/run" "$PWD/wait-for-pause.sh" "${whole[@]}" 2>&1 | sed '1,/^Round 1004\. Checking/d' | tr '\n' ';'; }
q "999 0|1004 0"; check a-trace-ends-as-the-last-check-begins 0 '^\+ set \+x \+v \+m;$' traced
mv "$T/run/wait-for-pause.log" "$T/run/old.log"; mkdir "$T/run/wait-for-pause.log"; q "999 0|1004 0"; check refuses-a-log-that-is-a-folder 1 'wait-for-pause\.log in this folder is not a plain file' line "${whole[@]}"; rmdir "$T/run/wait-for-pause.log"
ln -s "$T/run/old.log" "$T/run/wait-for-pause.log"; q "999 0|1004 0"; check refuses-a-log-that-is-a-link 1 'is not a plain file' line "${whole[@]}"; rm "$T/run/wait-for-pause.log"
printf 'exec() { [ $# -gt 0 ] || return 1; builtin exec "$@"; }\n' > "$T/nolog"; q "999 0|1004 0"; check refuses-a-log-that-it-cannot-open 1 'cannot write wait-for-pause\.log in this folder' env BASH_ENV="$T/nolog" Q="$T/q" PATH="$T/bin:$PATH" bash -c 'builtin exec bash "$1" "1000-2000"' _ "$T/wfp"
# the command has no terminal, though the script has one: nothing of it is a terminal, /dev/tty does not open, and a question ends at once without an answer
printf 'import os, pty, sys\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))\n' > "$T/pty.py"
printf '[ -t 0 ] || [ -t 1 ] || [ -t 2 ] || (: < /dev/tty) || ! ! read -r -p "Go on? " answer || touch ran\n' > "$T/run/ask.sh"
q "999 0|1004 0"; check the-command-has-no-terminal 0 'Checking whether' w "MARK=$T/run/ran" timeout 60 python3 -I "$T/pty.py" bash -c 'cd "$1" && [ -t 0 ] && bash "$2" NEED=160 PAUSES=1000-2000 "RUN=bash ask.sh"' _ "$T/run" "$PWD/wait-for-pause.sh"
# the script as the only process of its terminal, as in "tmux new -d 'bash wait-for-pause.sh ...'": setsid stays there and waits. With all of it taken from the
# terminal nobody held that any more, and it closed as the command started: no code came back, and the hang-up could have come before the command had left it
q "999 0|1004 0"; check alone-in-its-terminal-it-stays-until-the-command-has-ended 43 'Checking whether' w timeout 60 python3 -I "$T/pty.py" env -C "$T/run" bash "$PWD/wait-for-pause.sh" NEED=160 PAUSES=1000-2000 "RUN=bash slow43.sh"

# when the log cannot be trusted
q "999 -60000"; check a-block-from-the-future-is-not-fresh 1 'no fresh round in the log' run "1000-2000"
q "999 -1000|1004 -1000"; check a-clock-a-second-behind-is-fine 0 '^Round 1004\. Checking whether the command may run' run "1000-2000"
q "999 60000"; check an-old-block-is-not-fresh 1 'no fresh round in the log' run "1000-2000"
q "999 0 1|1004 0 1"; check a-failed-read-is-no-reading 1 'no fresh round in the log' run "1000-2000"
q "999 0|1004 0"; check needs-no-date-command 0 '^Round 1004\. Checking whether the command may run' env Q="$T/q" PATH="$T/d:$T/bin:$PATH" TMUX=x timeout 60 bash "$T/wfp" "1000-2000"
[ "$took" -lt 10 ] || { echo "FAIL needs-no-date-command: took $took s"; bad=$((bad + 1)); }
q "999 0|1004 0"; check refuses-a-bash-without-its-clock 1 'bash 5 or later is needed' w BASH_ENV="$T/bash4" timeout 60 bash "$T/wfp" "1000-2000"
q "999 0|999 0 0 30"; check a-read-that-hangs-is-cut-off 1 'round 1000 did not come in time' w READ_S=2 SLACK=1 timeout 60 bash "$T/wfp" "1000-2000"
[ "$took" -lt 20 ] || { echo "FAIL a-read-that-hangs-is-cut-off: took $took s"; bad=$((bad + 1)); }
q "999 0|1004 0 0 4"; check no-start-after-the-time-is-up 1 'round 1000 did not come in time' w SLACK=1 timeout 60 bash "$T/wfp" "1000-2000"

# 2.7 of the fifth review (Codex, 21 December): the line before the last check promises nothing, a refusal says what is left after the
# margins, and the age of a block is counted up from microseconds
q "999 0|1022 0"; check past-the-end-it-checks-and-refuses 1 '^Round 1022\. Checking whether the command may run\. ;; round 1022: 0 rounds of the pause are left after the margins' w NEED=1 timeout 60 bash "$T/wfp" "1000-1021"
# 250.9 and 250.1 ms are 251 (250.1 is 250 when counted down or rounded), and 250.0 ms is 250
got=$(bash -c 'eval "$(grep "^young() " wait-for-pause.sh)"; AHEAD_MS=2000; STALE_MS=5000; unset EPOCHREALTIME; for t in 1000.250900 1000.250100 1000.250000; do EPOCHREALTIME=$t; young 1000000; printf "%s %s;" "$?" "$ms"; done')
if [ "$got" = "0 251;0 251;0 250;" ]; then echo "ok   the-age-of-a-block-counts-up-from-microseconds"; else echo "FAIL the-age-of-a-block-counts-up-from-microseconds: $got, not 0 251;0 251;0 250;"; bad=$((bad + 1)); fi
# a read that works and finds nothing (1.3 of the fourth review, 1.2.5 of the fifth): one line below the command, and a refusal
q "none"; out=$(run "1000-2000" 2>&1); code=$?
if [ "$code" = 1 ] && [ "$(grep -vc '^Your command: ' <<<"$out")" = 1 ] && grep -q '^wait-for-pause: no fresh round in the log of monad-ledger-tail' <<<"$out"; then echo "ok   an-empty-log-gives-one-line-and-a-refusal"
else echo "FAIL an-empty-log-gives-one-line-and-a-refusal: exit $code"; sed 's/^/     /' <<<"$out"; bad=$((bad + 1)); fi

# the script is ended while it waits: the command does not run
q "999 0"; rm -f "$T/run/ran" "$T/out"
( w timeout 60 bash "$T/wfp" "5000-6000" > "$T/out" 2>&1 ) & p=$!
for _ in $(seq 50); do grep -q 'min left' "$T/out" 2>/dev/null && break; sleep 0.2; done
if grep -q 'min left' "$T/out"; then pkill -TERM -f "$PWD/wait-for-pause.sh NEED=160 PAUSES=5000-6000"; wait $p; sleep 0.5
  if [ -e "$T/run/ran" ]; then echo "FAIL an-interrupted-wait-runs-the-command"; bad=$((bad + 1)); else echo "ok   an-interrupted-wait-does-not-run-the-command"; fi
else echo "FAIL an-interrupted-wait: it never started to wait"; sed 's/^/     /' "$T/out"; bad=$((bad + 1)); kill $p; fi

# 2.8 of the sixth review (Codex, 21 December): the newest round of the log is the highest that can be read, whatever its stamp. A stamp
# that is not digits in a string, or two stamps of that round, give no round at all, never an older one: here 1061, and 1060 before it
q "999 0|1061 0 0 0 0 num"; check the-newest-round-with-its-stamp-a-number-gives-no-round 1 'round 1000 did not come in time' w SLACK=3 timeout 60 bash "$T/wfp" "1000-2000"
q "999 0|1061 0 0 0 0 null"; check the-newest-round-without-a-stamp-gives-no-round 1 'round 1000 did not come in time' w SLACK=3 timeout 60 bash "$T/wfp" "1000-2000"
q "999 0|1061 0 0 0 0 int"; check a-round-that-is-a-number-counts 1 'missed the start of the pause: round 1061' run "1000-2000"
q "999 0|1004 0 0 0 0 twice"; check the-newest-round-with-two-stamps-gives-no-round 1 'round 1000 did not come in time' w SLACK=3 timeout 60 bash "$T/wfp" "1000-2000"
# a stamp ahead is held to 2000 ms in microseconds, before any rounding: 2000.9 ms ahead is refused, 2000.0 ms is taken
got=$(bash -c 'eval "$(grep "^young() " wait-for-pause.sh)"; AHEAD_MS=2000; STALE_MS=5000; unset EPOCHREALTIME; for t in 999.999100 1000.000000; do EPOCHREALTIME=$t; ms=x; young 1002000; printf "%s %s;" "$?" "$ms"; done')
if [ "$got" = "1 x;0 -2000;" ]; then echo "ok   a-stamp-2000.9-ms-ahead-is-refused"; else echo "FAIL a-stamp-2000.9-ms-ahead-is-refused: $got, not 1 x;0 -2000;"; bad=$((bad + 1)); fi
# 2.9 of the sixth review: the whole script with its clock held, the newest block 250000, 250001 and 250900 us old. Of 1000-1657, 640
# rounds are left after the margins when the block is 250 ms old, 639 from 250.001 ms on
for a in "250000 0 ^Round 1004\. Checking whether the command may run" "250001 1 round 1004: 639 rounds of the pause are left after the margins" "250900 1 round 1004: 639 rounds of the pause are left after the margins"; do
  read -r us code pat <<<"$a"; printf 'unset EPOCHREALTIME; EPOCHREALTIME=1800000000.%s\n' "$us" > "$T/clock"
  q "999 =1800000000000|1004 =1800000000000"; check "a-held-clock-$us-us-old" "$code" "$pat" w BASH_ENV="$T/clock" timeout 60 bash "$T/wfp" "1000-1657"
done
# the last check reads the clock of the machine itself: the part of the script from the line that promises nothing on, with an uptime_s
# that says the time is up, refuses, though everything before it was in time
cat > "$T/last.sh" <<'L'
eval "$(grep -E '^(die|young)\(\) ' wait-for-pause.sh)"
uptime_s() { up=1000; }
AHEAD_MS=2000; FAST_MS=250; HANDOFF=4; STALE_MS=5000; NEED=160; need=640
up=0; end=100; from=1000; now=1004; to=2000; stamp=$(( ${EPOCHREALTIME/[.,]/} / 1000 )); RUN="touch $1"; run=(touch "$1"); LOG=x; exec 3> /dev/null
eval "$(sed -n '/^echo .*Checking whether the command may run/,/^exec setsid /p' wait-for-pause.sh)"
L
check the-last-check-reads-the-clock-itself 1 'round 1000 did not come in time' bash "$T/last.sh" "$T/run/ran"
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
  q "999 0|1061 0 0 0 0 $form"; check "a-round-in-another-form-is-no-round-$form" 1 'round 1000 did not come in time' w SLACK=5 timeout 60 bash "$T/wfp" "1000-2000"
done
q "999 0|1004 0 0 0 0 dupkey"; check a-line-with-a-key-twice-is-no-round 1 'round 1000 did not come in time' w SLACK=5 timeout 60 bash "$T/wfp" "1000-2000"
# NEWEST alone, on the lines given: what it prints, in brackets. Remainder 8: nothing when the newest round has no stamp that can be read,
# or two stamps (the script failed on "1004 None" or on two stamps, but with an error of bash); 2.9: nothing for a round in another form,
# or a key twice in any line
NEWEST_PY=$(sed -n "/^read -r -d '' NEWEST <<'PY'\$/,/^PY\$/{//!p}" wait-for-pause.sh)
nw() { local o; o=$(printf '%s\n' "$@" | python3 -I -c "$NEWEST_PY"); echo "NEWEST:[$o]"; }
pb() { printf '{"fields":{"message":"proposed_block","round":%s,"block_ts_ms":%s}}' "$1" "$2"; }       # round and stamp as JSON
old=$(pb '"1003"' '"1699999999700"'); AT='"1700000000000"'
check newest-reads-digits-in-a-string 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" "$(pb '"1004"' "$AT")"
check newest-reads-a-whole-json-number 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" "$(pb 1004 "$AT")"
check newest-reads-15-digits 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" "$(pb '"000000000001004"' "$AT")"
check newest-a-proposed-block-without-a-round-does-not-count 0 '^NEWEST:\[1004 1700000000000\]$' nw "$old" '{"fields":{"message":"proposed_block"}}' "$(pb '"1004"' "$AT")"
check newest-no-stamp-that-can-be-read 0 '^NEWEST:\[\]$' nw "$old" "$(pb '"1004"' null)"
check newest-two-stamps 0 '^NEWEST:\[\]$' nw "$old" "$(pb '"1004"' "$AT")" "$(pb '"1004"' '"1699999991000"')"
for r in 1004.0 1.004e3 '"0000000000001004"' 1000000000000000 true null '"1004 "' -1004; do
  check "newest-a-round-in-another-form-$r" 0 '^NEWEST:\[\]$' nw "$old" "$(pb "$r" "$AT")"
done
check newest-a-key-twice-in-the-newest-line 0 '^NEWEST:\[\]$' nw "$old" '{"fields":{"message":"proposed_block","round":"1004","block_ts_ms":"1699999999500","block_ts_ms":"1700000000000"}}'
check newest-a-key-twice-in-another-line 0 '^NEWEST:\[\]$' nw '{"fields":{"message":"other","note":1,"note":2}}' "$old" "$(pb '"1004"' "$AT")"
# remainder 9 of the seventh review: young() at its bounds, 5 s old and 2 s ahead, both taken, a microsecond more is not; ms counts up from
# microseconds, and towards zero below zero
yg() { bash -c 'unset EPOCHREALTIME; EPOCHREALTIME=$1 STALE_MS=5000 AHEAD_MS=2000; eval "$(grep "^young() " wait-for-pause.sh)"; young "$2" && echo "fresh $ms"' _ "$@"; }
check young-4999999-us-old 0 '^fresh 5000$' yg 1700000004.999999 1700000000000
check young-5000000-us-old 0 '^fresh 5000$' yg 1700000005.000000 1700000000000
check young-5000001-us-old 1 '' yg 1700000005.000001 1700000000000
check young-1999999-us-ahead 0 '^fresh -1999$' yg 1699999998.000001 1700000000000
check young-2000000-us-ahead 0 '^fresh -2000$' yg 1699999998.000000 1700000000000
check young-2000001-us-ahead 1 '' yg 1699999997.999999 1700000000000

# ---- the commands of the README, the restart and the upgrade, and the form of the upgrade on the page, pasted as they stand, with a pretend log, a pretend
# systemctl and a pretend upgrade that only say that they ran. The script runs the command itself since the twelfth review (Codex, 23 December): behind &&
# it ran on any exit 0, which an empty file gives, a lost & and a line broken in the middle too. The shell has a NEED, a list and a command from before, and
# none of them may count. The block has a folder of its own
D=$T/paste; mkdir "$D" "$D/bin" && cp wait-for-pause.sh "$D/" || { echo "cannot make a temporary folder"; exit 1; }
cat > "$D/bin/journalctl" <<'J'
#!/bin/bash
echo >> "$Q.in"; sleep "${NAP:-0}"; echo >> "$Q"; date +%s%3N > "$Q.at"; r=$((FIRST + ${JUMP:-4})); [ "$(wc -l < "$Q")" -gt "${HOLD:-1}" ] || r=$((FIRST - 1))
printf '{"fields":{"message":"proposed_block","round":"%s","block_ts_ms":"%s"}}\n' "$r" "$(date +%s%3N)"
J
for name in systemctl reboot; do printf '#!/bin/bash\necho "ran: %s $*"; date +%%s%%3N > "$Q.ran"\n' "$name" > "$D/bin/$name"; done; printf '#!/bin/bash\necho "ran: my-upgrade.sh"\n' > "$D/my-upgrade.sh"; chmod +x "$D"/bin/* "$D/my-upgrade.sh"
commands() { awk -v n="$1" '/^```bash$/ { i++; on = 1; next } /^```$/ { on = 0 } on && i == n' README.md; }                  # the n-th block of them
part() { sed -nE "s/^bash 'wait-for-pause\\.sh' NEED=([0-9]+) \"PAUSES=([^\"]*)\" \"RUN=([^\"]*)\"\$/\\$2/p" <<<"$1"; }          # of the line in it: 1 NEED, 2 the list, 3 the command
of() { local l; l=$(part "$1" 2); echo "${l%%-*}"; }                                                                            # your last round before its first pause
alone() { env -u NEED -u PAUSES -u RUN Q="$D/calls" PATH="$D/bin:$PATH" TMUX=x "$@"; }                                         # with the pretend log of this block
logged() { if [ -e "$D/wait-for-pause.log" ]; then sed 's/^/log: /' "$D/wait-for-pause.log"; else echo "no log"; fi; }
pasted() {  # what is pasted, and your last round before its first pause: what the terminal shows, the log, how many commands ran, the exit
  local out code; : > "$D/calls"; rm -f "$D/wait-for-pause.log"
  out=$(cd "$D" && alone NEED=1 PAUSES="$2-$(($2 + 3000))" "RUN=echo ran: the one of before" FIRST="$2" timeout 60 bash -c "$1" 2>&1); code=$?; out+=$'\n'$(logged)
  printf '%s\ncommands: %s, exit %s\n' "$out" "$(grep -cE '^(log: )?ran: ' <<<"$out")" "$code"
}
restart=$(commands 1); upgrade=$(commands 2); form=$(sed -nE "s/^ *<pre>(bash 'wait-for-pause\.sh' .*)<\/pre>\$/\1/p" index.html)
for what in restart upgrade; do
  text=${!what}; line=$(tail -n 1 <<<"$text"); need=$(part "$text" 1); command=$(part "$text" 3); pair=$(part "$text" 2 | grep -oE '^[0-9]+-[0-9]+'); pair=${pair:-1000-1001}; first=${pair%-*}; long=$(( (${pair#*-} - first) * 3 / 10 ))
  [ "$what" = restart ] && ran='systemctl restart monad-bft monad-execution monad-rpc' || ran='my-upgrade\.sh'
  right="^Your command: $command\$ ;; ^Round .* starts after round $first, .* lasts about $long s\\. NEED=$need s\\.\$ ;; ^log: [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z NEED=$need PAUSES=$pair RUN=$command\$ ;; ^Round .* What it prints goes to $D/wait-for-pause\\.log\\.\$ ;; ^log: ran: $ran\$ ;; ^commands: 1, exit 0\$"
  check "readme-the-$what" 0 "$right" pasted "$text" "$first"
  check "readme-a-letter-before-the-$what" 0 "$right" pasted "y$text" "$first"
  check "readme-a-letter-before-the-line-of-the-$what" 0 '^no log$ ;; ^commands: 0, exit 127$' pasted "y$line" "$first"
done
check page-the-form-of-the-upgrade-is-refused 0 'give the list of pauses ;; ^no log$ ;; ^commands: 0, exit 1$' pasted "$form" 1000

# The looks of the README after a lost connection, taken out of it (2 and 3 of the sixteenth review, Codex, 23 December). The third finds the line of the last wait
# among all that commands print: one ends without a line break, so that the next wait begins on its line, and each prints a time and NEED= of its own at its end, and
# a zero byte, at which grep without -a names a binary file and shows no line (the lead, 23 December)
look() { sed -n '/^If the connection was lost/,/^That leaves three cases/p' README.md | sed -nE "s/^$1\\. [^\`]*\`([^\`]*)\`.*/\\1/p"; }
mkdir "$D/looks" && cp wait-for-pause.sh "$D/looks/"; printf 'printf "%%s NEED=300 elapsed=4\\0" "$(date -u +%%FT%%TZ)"\n' > "$D/looks/timed.sh"
last() { local first third; third=$(look 3); for first in 1000 5000; do : > "$D/calls"; (cd "$D/looks" && alone FIRST=$first timeout 20 bash wait-for-pause.sh NEED=160 "PAUSES=$first-$((first + 2000))" "RUN=bash ./timed.sh") > /dev/null 2>&1; done; (cd "$D/looks" && bash -c "$third") | tr -d '\0'; }
check readme-the-third-look-finds-the-last-wait 0 '^.* NEED=300 elapsed=4[0-9T:-]+Z NEED=160 PAUSES=5000-7000 RUN=bash \./timed\.sh$' last
# the first look sees an upgrade as long as bash stays, and not one that has left bash: so the README asks an upgrade to keep it. In the background of this test
# setsid has no terminal to stand at, so that nothing else names the upgrade, as after a lost connection
printf '{\nsleep 4.0625\n}\n' > "$D/looks/stays.sh"; printf '{\nexec sleep 4.0625\n}\n' > "$D/looks/leaves.sh"
seen() {
  local name; for name in stays leaves; do : > "$D/calls"; (cd "$D/looks" && alone FIRST=1000 bash wait-for-pause.sh NEED=160 PAUSES=1000-3000 "RUN=bash ./$name.sh") > /dev/null 2>&1 &
    sleep 2; echo "$name: $(bash -c "$(look 1)" | grep -c "[0-9] bash \./$name\.sh\$") seen, $(pgrep -cxf 'sleep 4.0625') at work"; wait; done
}
check readme-the-first-look-sees-an-upgrade-that-keeps-bash 0 '^stays: 1 seen, 1 at work$ ;; ^leaves: 0 seen, 1 at work$' seen

# What a paste can lose: every start and every end of the text, sign by sign; the whole text again over every part of it that was left at the prompt; a line
# break at every place. All of them go to an interactive bash with the start of the script beside it, up to where it has checked what it was given. There it
# says what it took, and returns 1, then 0: whatever else runs has run without a wait, and what the script takes is the whole line. The commands of the README,
# and two of one word: with the name before the quotes, those two run at once when the line breaks before them. The file of an upgrade may have any name, and
# one can be left from the last time: beside the script lie files called as every start of its name, and one called NEED=300. Without quotes around the name of
# the script, a line cut or broken in front of .sh ran the first, and one that began with the sh of that name the last (the fourteenth review, Codex, 23
# December).
# Then every part lost in the middle, one sign or more, with my-upgrade.sh alone beside the script. Here the script may take another line, with a smaller NEED
# for one, but nothing runs beside it. With double quotes around the name of the script two of them met, and bash "./my-upgrade.sh" was left. For any name this
# does not hold, bash 'wait.sh' for one, and the texts promise only a start, an end and a line break
mkdir "$D/lost" "$D/middle" && cp "$D/my-upgrade.sh" "$D/lost/" && cp "$D/my-upgrade.sh" "$D/middle/" && { sed '/^command -v setsid /,$d' wait-for-pause.sh; echo 'echo "script: $NEED|$PAUSES|$RUN"; exit "$CODE"; }'; } > "$D/lost/wait-for-pause.sh" && cp "$D/lost/wait-for-pause.sh" "$D/middle/"
name=wait-for-pause.sh; for ((k = 1; k < ${#name}; k++)); do printf 'echo "ran: the file %s"\n' "${name:0:k}" > "$D/lost/${name:0:k}"; done; echo 'echo "ran: the file NEED=300"' > "$D/lost/NEED=300"
cat > "$D/lost.py" <<'L'
import concurrent.futures as cf, os, subprocess, sys
text, right = sys.argv[1], "script: " + "|".join(sys.argv[2:])
MIDDLE = os.environ.get("MIDDLE")
def losses(t):
    if MIDDLE: yield from (("a part in the middle", t[:i] + t[j:]) for i in range(1, len(t)) for j in range(i + 1, len(t))); return
    for k in range(len(t) + 1):
        yield from (("the start", t[k:]), ("the end", t[:k]), ("again over a part", t[:k] + t), ("a line break", t[:k] + "\n" + t[k:]))
def one(job):
    (how, t), code = job
    out = subprocess.run(["bash", "--norc", "-i"], input=t + "\n", cwd="middle" if MIDDLE else "lost", env={**os.environ, "CODE": code}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True).stdout.split("\n")
    calls = [l for l in out if l.startswith("script: ")]; other = [l for l in out if l.startswith("ran: ")]
    if not MIDDLE: other += [l for l in calls if l != right]
    return how, t, calls.count(right), other
with cf.ThreadPoolExecutor(8) as ex: got = list(ex.map(one, [(l, code) for code in ("0" if MIDDLE else "10") for l in losses(text)]))
bad = [g for g in got if g[3] or g[2] > 1]                # anything else, or the script twice from one paste
for how, t, n, other in bad[:3]: print(f"{how} lost: {t!r}\n  {other}, {n} calls")
print(f"{len(got)} pastes, {sum(g[2] for g in got)} calls of the script with the whole line, {len(bad)} with anything else")
L
lost() { (cd "$D" && alone timeout 60 python3 -I lost.py "$1" "$(part "$1" 1)" "$(part "$1" 2)" "$(part "$1" 3)"); }
for what in restart upgrade; do check "readme-the-$what-with-a-part-lost" 0 '^[0-9]+ pastes, [1-9][0-9]* calls of the script with the whole line, 0 with anything else$' lost "${!what}"; done
for name in wait-for-pause NEED=300; do check "an-upgrade-called-$name-with-a-part-lost" 0 '^[0-9]+ pastes, [1-9][0-9]* calls of the script with the whole line, 0 with anything else$' lost "${upgrade/my-upgrade.sh/$name}"; done
for word in reboot "$D/lost/my-upgrade.sh"; do check "a-command-of-one-word-with-a-part-lost-${word##*/}" 0 '^[0-9]+ pastes, [1-9][0-9]* calls of the script with the whole line, 0 with anything else$' lost "${upgrade/bash .\/my-upgrade.sh/$word}"; done
one=${upgrade/bash .\/my-upgrade.sh/reboot}; for what in readme-the-restart readme-the-upgrade a-command-of-one-word; do text=${what##*-}; text=${text/word/one}
  MIDDLE=1 check "$what-with-its-middle-lost" 0 '^[0-9]+ pastes, 0 calls of the script with the whole line, 0 with anything else$' lost "$(tail -n 1 <<<"${!text}")"; done

# ---- the walk through the whole path after the eleventh review (22 December): a copy of the script that is not whole. The log is in the pause already, so
# that the whole file runs the command; every cut of it after a line, the empty file too, and one in every 97 bytes must not
try() { rm -f "$D/ran"; : > "$D/calls"; (cd "$D" && alone FIRST=1000 timeout 20 bash cut.sh NEED=160 PAUSES=1000-3000 "RUN=touch ran") > /dev/null 2>&1; [ -e "$D/ran" ]; }
cuts() {
  local k n b; n=$(wc -l < wait-for-pause.sh); b=$(wc -c < wait-for-pause.sh)
  for ((k = 0; k < n; k++)); do head -n "$k" wait-for-pause.sh > "$D/cut.sh"; ! try || { echo "cut after line $k it runs the command"; return 1; }; done
  for ((k = 97; k < b - 1; k += 97)); do head -c "$k" wait-for-pause.sh > "$D/cut.sh"; ! try || { echo "cut after byte $k it runs the command"; return 1; }; done
  cp wait-for-pause.sh "$D/cut.sh"; try || { echo "the whole file does not run the command"; return 1; }; echo "only the whole file runs the command"
}
check a-copy-cut-short-runs-nothing 0 '^only the whole file runs the command$' cuts
# the same for an upgrade of a person's own, 1 of the twelfth review: with all of it between { and }, as the README says, a cut after any line does nothing;
# without them a cut leaves the node stopped
own() {
  local k; printf '%s\n' '#!/bin/bash' '{' 'set -e' 'echo "ran: stop"' 'echo "ran: install"' 'echo "ran: start"' '}' > "$D/own.sh"; grep -v '^[{}]$' "$D/own.sh" > "$D/bare.sh"
  for ((k = 0; k < 7; k++)); do head -n "$k" "$D/own.sh" > "$D/cut.sh"; [ -z "$(bash "$D/cut.sh" 2>/dev/null)" ] || { echo "cut after line $k it does something"; return 1; }; done
  echo "whole: $(bash "$D/own.sh" | tr '\n' ' ')"; head -n 3 "$D/bare.sh" > "$D/cut.sh"; echo "cut without them: $(bash "$D/cut.sh" | tr '\n' ' ')"
}
check an-upgrade-between-braces-cut-short-does-nothing 0 '^whole: ran: stop ran: install ran: start $ ;; ^cut without them: ran: stop $' own
# the file is written over in place while the script waits, as scp does it, by one with a shorter header; then the log jumps to 400 rounds into the pause
over() {
  cp wait-for-pause.sh "$D/over.sh"; : > "$D/calls"; : > "$D/over.out"; rm -f "$D/ran"
  ( cd "$D" && { alone FIRST=1000 HOLD=4 JUMP=400 timeout 60 bash over.sh NEED=160 PAUSES=1000-2000 "RUN=touch ran"; echo "exit $?"; } > "$D/over.out" 2>&1 ) &
  for _ in $(seq 100); do grep -q 'NEED=160 s\.' "$D/over.out" && break; sleep .05; done
  { head -n 1 wait-for-pause.sh; tail -c +"$1" wait-for-pause.sh; } > "$D/over.sh"; wait $!; cat "$D/over.out"; [ -e "$D/ran" ] && echo "the command ran" || echo "the command did not run"
}
for less in 1400 1700 2000; do check "a-file-written-over-changes-no-wait-$less" 0 'missed the start of the pause: round 1400 ;; ^exit 1$ ;; ^the command did not run$' over $less; done

# ---- a key goes to what runs on the terminal when it arrives, and that can be the upgrade; the eleventh and the twelfth review. The commands of the README in
# an interactive bash on a terminal of its own. A key in the wait ends it: in the second between two reads, and in a read, and without the key the command
# does run in that time. After the stop no key and no closed window reaches the upgrade, though it writes between the stop and the start: a terminal
# held with Ctrl-S stopped it there, and a closed one ended it
cat > "$D/keys.py" <<'K'
import os, pathlib, pty, select, signal, sys, time
text, mark, after, key, most, until = sys.argv[1:]; pid, fd = pty.fork(); seen = b""; log, q = pathlib.Path("wait-for-pause.log"), os.environ["Q"]
if pid == 0: os.execvp("bash", ["bash", "--noprofile", "--norc", "-i"])
lines = lambda name: pathlib.Path(name).read_bytes().count(b"\n") if os.path.exists(name) else 0
def there(m):                                                       # words in the log, the start of the n-th read, or words on the terminal
    if m.startswith("log:"): return log.exists() and m[4:] in log.read_text()
    return lines(q + ".in") >= int(m[5:]) if m.startswith("read:") else m.encode() in seen
def pump(seconds, m=None):                                          # shows what the terminal shows for so long, or until m is there
    global seen
    end = time.monotonic() + seconds
    while time.monotonic() < end and not (m and there(m)):
        if fd < 0: time.sleep(.05)
        elif select.select([fd], [], [], .05)[0]:
            try: seen += os.read(fd, 65536)
            except OSError: return
pump(10, "$ "); os.write(fd, text.encode() + b"\n"); pump(20, mark); pump(float(after)); print("in a read: " + ("yes" if lines(q + ".in") > lines(q) else "no"))
if key == "a closed window": os.close(fd); fd = -1
elif key != "no key": os.write(fd, {"Ctrl-C": b"\x03", "Ctrl-Z": b"\x1a", "Ctrl-\\": b"\x1c", "Ctrl-S": b"\x13"}[key])
pump(float(most), until); os.kill(pid, signal.SIGKILL); print(seen.decode(errors="replace").replace("\r", ""))
K
pressed() {  # the text, how many reads give the round before its pause, the seconds of a read; then the mark, the seconds after it, the key, and for how long it looks on, or until what
  local out; : > "$D/calls"; : > "$D/calls.in"; rm -f "$D/wait-for-pause.log"
  out=$(cd "$D" && alone FIRST="$(of "$1")" HOLD="$2" NAP="$3" PS1='$ ' TERM=dumb timeout 60 python3 -I keys.py "$1" "$4" "$5" "$6" "$7" "${8:-log:ran: start}" 2>&1; logged)
  printf '%s\ncommands: %s\n' "$out" "$(grep -c '^log: ran: ' <<<"$out")"
}
check ctrl-c-in-the-wait-and-no-command-runs 0 '^in a read: no$ ;; \^C ;; ^commands: 0$' pressed "$restart" 4 0 ' s. NEED=160 s.' 1.5 Ctrl-C 6
check without-that-key-the-command-runs 0 '^in a read: no$ ;; ^commands: 1$' pressed "$restart" 4 0 ' s. NEED=160 s.' 1.5 'no key' 6
check ctrl-c-in-a-read-of-the-log-and-no-command-runs 0 '^in a read: yes$ ;; \^C ;; ^commands: 0$' pressed "$restart" 3 0.8 read:3 0.3 Ctrl-C 6
check without-that-key-in-a-read-the-command-runs 0 '^in a read: yes$ ;; ^commands: 1$' pressed "$restart" 3 0.8 read:3 0.3 'no key' 6
# the same in the very first read, when the script has said nothing yet but that it has the whole line (4.3 and 5 of the thirteenth review)
check ctrl-c-in-the-first-read-and-no-command-runs 0 '^in a read: yes$ ;; ^Your command: ;; \^C ;; ^no log$ ;; ^commands: 0$' pressed "$restart" 1 0.8 read:1 0.3 Ctrl-C 6
check without-that-key-in-the-first-read-the-command-runs 0 '^in a read: yes$ ;; ^commands: 1$' pressed "$restart" 1 0.8 read:1 0.3 'no key' 6
printf 'set -e; echo "ran: stop"; for i in 1 2 3 4 5; do echo "it installs, $i"; sleep .3; done; echo "ran: start"; exit 43\n' > "$D/my-upgrade.sh"
check the-prompt-comes-back-with-the-code-of-the-command 0 '^log: ran: start$ ;; ^the code is 43$ ;; ^commands: 2$' pressed "$upgrade"$'\n'"echo \"the code is \$?\"" 1 0 'log:ran: stop' 0.1 'no key' 8 'the code is 43'
for key in Ctrl-C Ctrl-Z 'Ctrl-\' Ctrl-S 'a closed window'; do
  check "an-upgrade-goes-on-to-its-start-after-${key// /-}" 0 '^log: ran: stop$ ;; ^log: it installs, 5$ ;; ^log: ran: start$ ;; ^commands: 2$' pressed "$upgrade" 1 0 'log:ran: stop' 0.4 "$key" 8
done

# Ctrl-Z around the last check, many times within some hundredths of a second, and fg three seconds later (Codex on the design, 23 December): a script stopped
# before its check has to check again and refuse, since the block is older than STALE_MS then; one that has checked runs the command at once. A process that
# bash makes with & took the key after the check, and fg started the command three seconds late. The second time with the job control of the shell passed on
cat > "$D/held.py" <<'H'
import os, pathlib, pty, re, select, shutil, signal, subprocess, sys, time
text, tries, key = sys.argv[1], int(sys.argv[2]), sys.argv[3]
if len(sys.argv) == 4:                                              # all tries side by side, each in a folder of its own
    out = [p.communicate()[0].split() for p in [subprocess.Popen([sys.executable, "-I", __file__, text, str(tries), key, str(i)], stdout=subprocess.PIPE, text=True) for i in range(tries)]]
    late = [int(o[0]) for o in out if o and o[0] != "none"]; print(f"{tries} tries, {len(late)} ran, the latest {max(late, default=-1)} ms after the read of the log"); sys.exit()
here = pathlib.Path(sys.argv[4] + ".try"); here.mkdir(); shutil.copy("wait-for-pause.sh", here); os.chdir(here); q = os.environ["Q"] = str(pathlib.Path("calls").absolute()); pid, fd = pty.fork(); seen = b""
if pid == 0: os.execvp("bash", ["bash", "--noprofile", "--norc", "-i"])
def pump(seconds, words=None):
    global seen
    end = time.monotonic() + seconds
    while time.monotonic() < end and not (words and re.search(words, seen)):
        if select.select([fd], [], [], .0002)[0]:
            try: seen += os.read(fd, 65536)
            except OSError: return
# the line itself, not a trace of it. Ctrl-S waits for its end: a key before that holds the script in front of the check, and the check then refuses
pump(10, rb"\$ "); os.write(fd, text.encode() + b"\n"); pump(20, rb"\nRound \d+\. Checking whether" + (b"" if key == "Ctrl-Z" else rb"[^\n]*\n"))
for _ in range(120 if key == "Ctrl-Z" else 1): os.write(fd, {"Ctrl-Z": b"\x1a", "Ctrl-S": b"\x13"}[key]); pump(.0003)
pump(3); os.write(fd, {"Ctrl-Z": b"\nfg\n", "Ctrl-S": b"\x11"}[key]); pump(2.5); os.kill(pid, signal.SIGKILL)
print(int(open(q + ".ran").read()) - int(open(q + ".at").read()) if os.path.exists(q + ".ran") else "none")
H
held() {  # the text, the key, and what the login brought along
  local h; h=$(mktemp -d "$D/held.XXXXXX") && cp wait-for-pause.sh "$h/" && (cd "$h" && alone STALE_MS=1000 FIRST="$(of "$1")" PS1='$ ' TERM=dumb timeout 60 env "${@:3}" python3 -I "$D/held.py" "$1" 12 "$2"); }
check ctrl-z-at-the-last-check-starts-nothing-late 0 '^12 tries, [1-9][0-9]* ran, the latest [0-9]{1,3} ms after the read of the log$' held "$restart" Ctrl-Z
check ctrl-z-at-the-last-check-with-job-control-passed-on 0 '^12 tries, [1-9][0-9]* ran, the latest [0-9]{1,3} ms after the read of the log$' held $'export SHELLOPTS\n'"$restart" Ctrl-Z
# Ctrl-S right after the line on the last check, and Ctrl-Q three seconds later. A bash that starts then may print a warning on a locale that this machine does not
# have, or a trace: on a held terminal the start waited for Ctrl-Q, minutes after the check (1 of the thirteenth review)
check ctrl-s-at-the-last-check-starts-nothing-late 0 '^12 tries, [1-9][0-9]* ran, the latest [0-9]{1,3} ms after the read of the log$' held "$restart" Ctrl-S
check ctrl-s-at-the-last-check-with-another-locale 0 '^12 tries, [1-9][0-9]* ran, the latest [0-9]{1,3} ms after the read of the log$' held "$restart" Ctrl-S LC_ALL=ru_RU.UTF-8
check ctrl-s-at-the-last-check-with-a-trace-passed-on 0 '^12 tries, [1-9][0-9]* ran, the latest [0-9]{1,3} ms after the read of the log$' held "$restart" Ctrl-S SHELLOPTS=braceexpand:hashall:interactive-comments:xtrace

echo "failed: $bad"; [ "$bad" = 0 ]
