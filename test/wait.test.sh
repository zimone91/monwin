#!/bin/bash
# Tests of wait-for-pause.sh with a pretend journalctl. No Monad machine needed, but Linux: bash test/wait.test.sh
cd "$(dirname "$0")/.." || exit 1; T=$(mktemp -d); bad=0; mkdir "$T/bin"
cat > "$T/bin/journalctl" <<'J'
#!/bin/bash
# Prints the last 30 seconds of a log in which rounds grow by 10 a second from 1000000 on, so that the tests are short.
# With -n it behaves like systemd 249 of Ubuntu 22.04: the first lines of the range. MODE: silent, behind, frozen (after 2 s), jump (after 2 s)
[ "${MODE:-}" = silent ] && exit 0
lines=1000; while [ $# -gt 0 ]; do [ "$1" = -n ] && lines=$2; shift; done
awk -v start="$START" -v now="$(date +%s%3N)" -v mode="${MODE:-}" 'BEGIN {
  if (mode == "frozen" && now > start + 2000) now = start + 2000
  add = (mode == "jump" && now > start + 2000) ? 1000 : 0; late = (mode == "behind") ? 60000 : 400
  for (t = now - 29900; t <= now; t += 100) { r = 1000000 + int((t - start) / 100) + add
    printf "{\"timestamp\":\"x\",\"level\":\"INFO\",\"fields\":{\"message\":\"proposed_block\",\"round\":\"%d\",\"parent_round\":\"%d\",\"epoch\":\"2629\",\"block_ts_ms\":\"%.0f\",\"now_ts_ms\":\"%.0f\"}}\n", r, r - 1, t - late, t
    printf "{\"timestamp\":\"x\",\"level\":\"INFO\",\"fields\":{\"message\":\"finalized_block\",\"round\":\"%d\",\"parent_round\":\"%d\",\"epoch\":\"2629\",\"block_ts_ms\":\"%.0f\",\"now_ts_ms\":\"%.0f\"}}\n", r - 2, r - 3, t - late - 200, t } }' | head -n "$lines"
J
chmod +x "$T/bin/journalctl"
t() { # name, expected code, pattern in the output, list, MODE, script
  local out code; out=$(PATH="$T/bin:$PATH" START=$(date +%s%3N) MODE=${5:-} TMUX='' STY='' timeout 60 bash "${6:-wait-for-pause.sh}" "$4" 2>&1); code=$?
  if [ "$code" = "$2" ] && grep -qE "$3" <<<"$out"; then echo "ok   $1"; else echo "FAIL $1: code $code"; echo "$out" | sed 's/^/     /'; bad=$((bad + 1)); fi; }
t waits-for-the-pause 0 '^Round 10000[34][0-9]\. The pause has started\.$' '1000030-1001000'
t takes-the-second 0 '^Round 10000[34][0-9]\. The pause has started\.$' '999000-999900 1000030-1001000'
t warns-without-tmux 0 'does not look like tmux' '1000030-1001000'
t all-over 1 'all pauses of the list are over' '999000-999900'
t no-round 1 'no fresh round in the log' '1000030-1001000' silent
t node-is-behind 1 'no fresh round in the log' '1000030-1001000' behind
t missed-the-start 1 'missed the start of the pause' '1000050-1001000' jump
t empty-list 1 'give the list of pauses' ''
t wrong-list 1 'give the list of pauses' '1000030-1001000; rm x'
sed 's/+ 100 ))/+ 1 ))/' wait-for-pause.sh > "$T/short.sh"; t round-stands-still 1 'did not come in time' '1000100-1001000' frozen "$T/short.sh"
sed 's/--since=-30s --no-pager/--since=-30s -n 30 --no-pager/' wait-for-pause.sh > "$T/n.sh"; t refuses-old-lines-of-ubuntu-22.04 1 'no fresh round in the log' '1000030-1001000' '' "$T/n.sh"
PATH="$T/bin:$PATH" START=$(date +%s%3N) MODE='' bash -c 'bash wait-for-pause.sh "1005000-1006000" >/dev/null 2>&1 & p=$!; sleep 2; kill -TERM $p; wait $p && echo ran > '"$T"'/next'
if [ -e "$T/next" ]; then echo "FAIL an interrupted wait runs the next command"; bad=$((bad + 1)); else echo "ok   an-interrupted-wait-does-not-run-the-next-command"; fi
rm -f "$T"/bin/journalctl "$T"/*.sh "$T/next"; rmdir "$T/bin" "$T"; echo "failed: $bad"; [ "$bad" = 0 ]
