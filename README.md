# MONwin: when to restart a Monad validator

A validator knows its turns in advance. Between two of its blocks there is a pause. A restart that fits into the pause costs no block, as long as the data from the public RPC is right. This repository finds the pauses and lets the node wait for one.

We needed it for our own node. On 16 December 2026 we moved validator 109 to v0.17.1: the node stopped right after one of its blocks, was in sync again 77 seconds later, and had 331 seconds until its next turn. It lost nothing.

## What is here

| File | What it does |
|---|---|
| `index.html`, `page.css`, `page.js` | A page. Type a validator ID and see the pauses as far ahead as the schedule is known. |
| `pauses.py` | The same calculation in the terminal. It lists the first 12 pauses ahead that are long enough in seconds, 4 minutes by default. Its last two lines are the command for the node, as the page writes it. The command picks on its own among all the pauses ahead that are long enough: the first 12 in the order of time whose first round is still ahead by the forecast and that hold 657 rounds or more, as `wait-for-pause.sh` needs with `NEED=160`. The script checks them again by the log of the node. On a slow chain the list and the command can differ far from any start. The page and the terminal count alike. With the same data, the same length of a round and the same length asked for, they give the same command. Each counts from its own reading, though, so even two readings made at once can differ: by a pause that starts within seconds, by one whose length is right at the limit, as a round may come out a little longer in one reading, or by one at the end of the known schedule. The tests check both on the same data. Needs Python 3 and nothing else. |
| `wait-for-pause.sh` | Runs on the node, waits until a pause starts, then runs your command. |
| `schedule.js`, `chain.js` | The calculation behind the page. |
| `validators.py` | Writes the names for the page. |

To open the page on your own computer, run `python3 -m http.server --bind 127.0.0.1` in this folder and go to http://localhost:8000.

The page can also show the name of a validator and whether its node runs the version that the Foundation expects. Run `python3 validators.py` for that. Without it you see what the chain gives: the stake, the share and the commission.

## Use it

1. Take the command from the page, or from the last two lines of `python3 pauses.py 109`. For testnet, add the network: `python3 pauses.py 132 testnet`. The command holds only pauses whose first round is still ahead by the forecast and that hold 657 rounds or more, as the script needs with `NEED=160`. The script checks for itself, by the log of the node: it takes a pause only before its start, and only if `NEED` fits before its end. With a smaller `NEED`, put shorter pauses into the command, from the table of the page or from the list of `pauses.py`. On a narrow screen the table hides their rounds, so take them from `pauses.py`. Copy both lines. The first one names the network and the validator. Check them, because the script on the node does not.
2. Copy `wait-for-pause.sh` to the node. Read it first: it is short, and you will run it as root. Then run `sha256sum wait-for-pause.sh` there. It has to give `8a3af342ede6939c321758cba9a1f1f14f3e5b91ed3dca85c3f2316af87ee5b2`. If it gives another sum, the copy is not this file: copy it again.
3. Open tmux on the node as root, in the folder of the script. The wait can take hours, and a lost connection can end it.
4. Paste the command. For a plain restart:

```bash
# mainnet, validator 109
bash 'wait-for-pause.sh' NEED=160 "PAUSES=131601362-131602431 131604765-131605913" "RUN=systemctl restart monad-bft monad-execution monad-rpc"
```

Leave out `monad-rpc` if your node does not run it. This restart starts the services again and does not check that the node is in sync.

Change only the seconds, the pauses, the services and the name of your own script. Leave the order, the names and the quotes as they are. Then neither a start or end lost in copying nor a line break makes the line run your command without the check.

Read the line before you paste it, because the pause can start at once. The script does not notice a digit missing in `NEED`, a letter missing in the name of a service, or the name of another file that is there too. Before it waits, it prints `Your command:` and `NEED`. At the prompt `>` the line is not whole: press Ctrl-C and paste both lines again. After an error, first look for `Your command:`, which the script prints after its first checks. If it is there, do not paste again while the script runs. If it is not, and the prompt is back, fix what the error names and paste both lines again.

`NEED` is how many seconds your command needs, from its start until the node is in sync again. The 160 here is our plain restart of 77 seconds with room to spare. An upgrade, a reboot or a long sync takes longer: measure it on your own node and set `NEED` to that, for example `NEED=300`. The script counts a round as 0.25 seconds (see Limits). It takes the first pause ahead that holds `NEED` and 17 rounds more, and skips shorter ones: 4 rounds for your last block to get out, 9 for the clocks (two seconds and a round) and 4 (a second) for the step to your command. At the start it checks once more, with the real age of the newest round in the log, counted up to the next millisecond, so a pause that only just fits can still be refused then. It runs your command only when the pause has begun and `NEED` still fits into what is left of it, as long as the list is right, the assumptions under Limits hold, and nothing stops the script for more than a second between that last check and your command: the whole delay from its last look at the clock to your command has to fit into that second.

**`RUN` is your command, and it runs by itself when the pause starts.** You may be away by then, so it has to bring the node back and check that it is in sync. Write the command in plain words, with only letters, digits and `/ . _ @ : = + -`. No shell reads it, so anything else goes into a script of your own. The terminal has no part in it: no key stops it, and neither does a closed window. It cannot ask you anything either. A question gets no answer, and an upgrade that asks one can end there with the node stopped. It runs in the folder where you started the script. What it prints goes to `wait-for-pause.log` there, and `tail -f wait-for-pause.log` shows it. A command that only stops the node would leave it down.

When you paste the line, you agree to the restart: from then on everything runs by itself. You can stay at the terminal and watch. Do not act by what you see there, because the screen can be late, for example if your computer slept. Ctrl-C ends the wait only if it reaches the node before the last check. Later no key stops your command, and the prompt comes back when it has ended.

If the connection was lost, or you do not know how a wait ended, do not start anything yet, not even a second wait. If the script ran in tmux, `tmux attach` brings you back to it. If it is not there or has ended, first see whether anything is still at work:

1. `pgrep -af 'bash '` lists what bash runs now: `wait-for-pause.sh` as long as it waits, then your own script as long as that runs. If `RUN` starts with another program, look for its name too.
2. `systemctl list-jobs` lists the services that systemd is still stopping or starting.

Repeat both until they show neither the script nor your command. Only then look at the node:

3. `date -u; systemctl show --timestamp=utc -p Id,ActiveState,ActiveEnterTimestamp monad-bft.service monad-execution.service monad-rpc.service` shows the time now and, for each service, whether it is active and when it last started, all in UTC. Leave out `monad-rpc.service` if your node does not run it.

That leaves three cases:

- A service is not `active`: the node or a part of it is down, whatever time stands beside it. Bring it back before anything else.
- All are `active`, and one or more started after you pasted the command: there was a restart. Check that every service your command restarts is among them, and that the node is in sync, because `active` does not mean that yet.
- All are `active`, and none started after that: nothing was restarted.

After an upgrade, check also which version is installed. A service that did not start again still runs the old one. Begin again, with a new list of pauses, only if the work is still to be done. What your command printed is in `wait-for-pause.log`, in the folder of the script. It can help you, but it decides nothing: a plain restart that works prints nothing.

For an upgrade, write a script that stops the node, installs the new version and starts it again. If a step fails, the script itself has to go back to the old version and start the node, because nobody is there to do it. Try both ways on testnet, and set `NEED` to the longer one. Put the whole script between a line with `{` and a line with `}`. Bash then reads all of it before it runs any of it, so a copy that lost its end does nothing. Bash has to stay until the upgrade has ended: do not replace it with `exec`, and leave nothing running in the background. Otherwise the look with `pgrep` above may not show an upgrade that is still at work.

Copy your script to the folder of `wait-for-pause.sh`, and keep no older script there. Its SHA-256 there has to be the same as where you tried it. It needs no right to execute, so leave it without. `wait-for-pause.sh` ends before the wait if there is no file of that name. It takes any file that is there, so compare the name in `RUN` with the name of your file before you paste. It does not look again, so do not change or move either file until your command has ended. Put the script into `RUN`. This one has a pause that holds 300 seconds:

```bash
# mainnet, validator 109
bash 'wait-for-pause.sh' NEED=300 "PAUSES=131578300-131580316" "RUN=bash ./my-upgrade.sh"
```

Read the release notes, prepare the config and download the packages before the wait, so that the stop stays short.

The numbers are rounds: your last one before the pause and your first one after it. Where the start of the next epoch is not known exactly, a round that may be yours counts as yours. The script reads the round of the newest proposed block from the log of `monad-ledger-tail`, so that service has to run. It takes the highest round it can read there. A round is 1 to 15 digits, in a string or as a whole JSON number. If the log gives that round a time it cannot read, or two times, or if a proposed block gives its round in another form, or a line of the log gives a key twice, the read finds no round at all and does not fall back to an older one. A later read may find one. For the script the pause has started when that round is at least 4 past your last round, whether or not your own block is in the log. The script itself only writes `wait-for-pause.log`. It returns an error and does not run your command if the log shows no fresh round, the pairs of the list do not follow each other, no pause of the list is ahead and long enough, the pause it takes ends more than 60,000 rounds after the round in the log, the round does not come in time, or at the start the round in the log is no longer fresh or too little of the pause is left. It also refuses when it first sees the pause more than 60 rounds after your last round, however much of it is left: for `1000-2000`, round 1061 is too late. Once it has taken a pause, such an error ends the run. It does not go on to the next pause of the list.

Measure your own restart before you choose a pause. Ours took 41 seconds from stop to start, 32 of them for `monad-execution` to stop, and 77 seconds until the node was in sync. We only take pauses of four minutes and longer.

Do not restart by the times of the page or of `pauses.py`. They are a forecast, counted on from the moment of the reading by the measured length of a round and the clock of your computer. On the blocks that our own full node recorded from 24 November to 22 December 2026, we tried 120,000 random moments. A countdown of five minutes ended before the validator's own last block in 0.6 % of them, and one of an hour in 2.3 %. If your computer sleeps and its clock is set back meanwhile, the countdown can be wrong by minutes, and the page may not notice. The script goes by the round itself, from the log of the node.

## How often a pause comes

| Share of the stake | Pauses of 4 minutes and longer |
|---|---|
| 0.3 % | about 80 a day |
| 0.5 % | about 27 a day |
| 0.75 % | about 6 a day |
| 1 % | about one a day |
| 2 % | hardly ever |

If there is no pause of the length you asked for, the page says so and shows the three longest it knows. The button "Longest" lists the twelve longest, whatever length is set.

## How it works

The leader of a round depends on two things, the number of the round and the stakes of the epoch:

1. The round number seeds ChaCha20, the way `seed_from_u64` does it in Rust.
2. The first 32 bytes are read as a little-endian number and taken modulo the total stake.
3. The result is looked up in the cumulative stakes, with the validators ordered by their SECP public key.

The rule is in the source of the node, [weighted_round_robin.rs](https://github.com/category-labs/monad-bft/blob/v0.17.1/monad-validator/src/weighted_round_robin.rs). It is the same in v0.16.7 and v0.17.1. Here it is written anew in JavaScript and in Python.

The stakes come from the staking precompile through the public RPC, from two endpoints picked at random, of different providers where the network has them. Mainnet has servers of three providers, and the two can both be from providers other than the Monad Foundation. On testnet both are servers of the Foundation. Each server first names its newest block. A server more than 60 blocks or 5 seconds behind the other gives its place, and two newest blocks at one height have to agree on their time. The epoch and the stakes are read at one block, 30 blocks behind the newest block of the slower server. That block stays when a server is replaced later. The reading ends with the newest block of the slower server and the nine blocks before it, which both read by their numbers. The time of that newest block has to be the one the slower server told with it. A block proposed again in between makes both ask once more, and a second mismatch fails the reading. The newest block is never older than the block read for the stakes. Each call of an answer counts on its own, so an error, an empty result or no answer at all in one call takes nothing from the others. The whole answer is refused when a part of it is not JSON-RPC 2.0, has a wrong id or repeats an id. Whatever both servers gave for the same calls is compared first, before any server is asked again or replaced, and any difference is an error with no pauses. A server that fails a question gets a second try, then another one takes its place, and what was read before is not read again. When a server comes back short for the blocks, with a failed request, a call without a result or a field that cannot be read, it also gets a second try, then gives its place, and both read those blocks again. The two end up with one provider only when no server of another provider is left. A list of fewer than 100 validators is refused as suspiciously small, on mainnet and on testnet; on 20 December 2026 the active set had 197 validators on mainnet and 200 on testnet.

Most servers of the public RPC do not give the round of a block. MONwin takes it from none of them and works it out from the authors. The author of a block led its round, and the authors of a group of blocks in a row show where in the schedule these blocks stand. Each block stands in a later round than the one before it. Rounds without a block can lie between them, and the times of the blocks limit how many: from the first of a group to the last, no more than fit at 0.25 seconds a round, with two seconds to spare. No rule of the protocol says so, but none of 14 million groups of ten blocks that our own node recorded on mainnet from 3 November to 23 December 2026 went past it. Every way to place a group counts. Where two ways give a block different rounds, MONwin keeps the first and the last of them. If a group fits nowhere, or if ten blocks fit in two places further apart than they can reach, there are no pauses at all.

The first group is forty blocks in a row, about 900 blocks before the newest one, or about 400 or 150 in the first minutes of an epoch. It is looked for in the schedule from a block whose round is written in the code. That search ends once it has found a place that fits and tried the ones that overlap it. Everything after it goes by the round of the middle block of the group, so the group has to be long enough to fit its own place alone. At a wrong place forty rounds would need the right leaders, in the right order, by chance. The more of the stake a few validators hold, the likelier that is. By the stakes of 24 December 2026 two rounds had the same leader once in 65 times on mainnet and once in 185 on testnet. As long as that happens no more often than once in 25 times, the chance that forty blocks fit a wrong place anywhere in the search is below one in a hundred billion, wherever the rounds without a block lie. If it is more often, MONwin gives no pauses. If the authors leave the middle block in more than one round, there are no pauses either, and a reading a little later takes other blocks.

The newest ten blocks are looked for from there. The authors are also a sample of the stakes: wrong stakes can still give the right authors for a few blocks. They cover the running epoch. Until the next one has blocks of its own, its stakes are checked only by comparing the two endpoints.

MONwin gives pauses only while the network runs at its usual pace. Each group of blocks may take 15 seconds at most. From the middle of the first group to the first block of any other it may take 0.6 seconds a block and 15 seconds more. If the network stood still, was very slow or went through many rounds without a block, the times allow so many rounds that a group can fit a wrong place. Then there are no pauses until the blocks that are read have come at the usual pace again. That takes a few minutes, or up to half an hour when it happened at the end of an epoch. Our own node recorded 14.3 million blocks on mainnet from 3 November to 23 December 2026. MONwin would have refused for this reason at one in 10,000 of them, and never for more than 30 seconds in a row.

The next epoch starts 5,000 rounds after the round of the boundary block of the running one, block 50,000 × N − 1 of epoch N. The blocks after it still belong to the running epoch until the next one starts. The round of the boundary block comes from ten authors too: its own, those of the four blocks before it and those of the five after it. Where they leave more than one round for it, as they can when its leader also had the round before or after and no block came in that one, every start that is possible counts, and a round in between is yours when either set of stakes gives it to you. A pause can come out shorter that way, but not longer, as long as the data from the RPC is right. The schedule then ends 50,000 rounds after the first start that is possible, because the epoch after the next one can begin there.

The stakes of an epoch are fixed at the boundary block of the one before, 5,000 rounds before it starts. Until that block, the schedule reaches to the earliest round in which the next epoch can start. After it, the next epoch appears, about 25 minutes before it starts. At the start of an epoch there are no pauses for about 50 seconds at the usual pace, because the blocks that are read have to be from that epoch. MONwin counts blocks for that: the 5,000th block after the boundary block is the first that has to be in the new epoch. If many rounds before the start had no block, it takes longer.

## How we checked it

On 17 December 2026 we compared the result with what the network did:

- Mainnet, the last 100 rounds of each of the 197 active validators on Watchtower. All 19,589 rounds belong to the validator we computed.
- Mainnet, epochs 2627 and 2628 from start to end. Every validator has as many rounds as in the Monad Monitor API, 100,507 in total.
- Mainnet, 89,970 rounds that our own full node recorded from epoch 2627 to 2629. The leader is right in every one, 552 missed rounds included.
- Testnet, the last 100 rounds of 11 validators on Watchtower. All match.
- Stake and commission of all 397 active validators of both networks are the same as in the Foundation's list.

On 20 December 2026, on mainnet: the author of each of the newest 200 blocks led the round that the RPC then gave for it, by our schedule. Shifted by one round, only 2 of 200 matched, about what chance gives. At the borders of epochs 2645 to 2646 and 2646 to 2647, the new stakes took over exactly 5,000 rounds after the round of the boundary block.

On 23 December 2026 most servers of the public RPC stopped giving the round of a block, and we checked the rounds that MONwin works out in its place:

- Mainnet, all 112,931 groups of forty blocks in a row and all 113,051 groups of ten, each within one epoch, that our own full node recorded in nine and a half hours of that day. The true round was never left out, and the middle block, the fifth of a ten, had only one round.
- Mainnet, the 285 borders of epochs that the node recorded from 3 November on. Each new epoch began exactly 5,000 rounds after the round of the boundary block.
- Testnet, the borders of epochs 1813 to 1816. By the authors around them, no other start fits.
- Testnet, a block from the log of our own node of 21 December. By the authors it is in the round that the log gives.

All of this is what we saw on those days. Without a connection, `npm test` and `python3 -m unittest discover test` repeat the calculation on real stakes and rounds of both networks. `npm test` also repeats it on the calls of the end of epoch 2646, as mainnet answered them, in `test/fixtures/`. It runs the page and both programs against a pretend RPC too: servers that lag, give wrong stakes, authors or times, an empty or a short answer, an answer about another block or a redirect, and the end of an epoch whose round the authors leave open. In most of these tests each pause is checked against the chain of the pretend RPC, which is a model: no round of the validator inside it, and a round that is or may be its own at each end. Where the start of the next epoch is in doubt, an end may be a round in doubt, as long as at least one of the two sets of stakes gives it to the validator. The JavaScript and the Python answers have to be the same. The Python tests check that the addresses of their examples do not get into the list of names, that two runs do not spoil it, and that a bad or an older answer leaves the old list alone. `bash test/wait.test.sh` runs the waiting script against a pretend log. We ran it on Ubuntu 22.04 and 24.04, and the other tests with Node 22.23.1 and Python 3.9.6 on macOS. `npm test` needs Node 22 or later.

## Put the page on a site

The page is static, there is nothing to build. Put `index.html`, `page.css`, `page.js`, `chain.js`, `schedule.js` and `wait-for-pause.sh` on your web server as they are, in one folder. Keep it a page of its own: the scripts of a page that holds it could change what it shows. All styles start with `.rw`, and the colours and fonts are variables at the top of `page.css`.

The page reads the whole list of validators and never asks about the ID you typed alone. Its requests are the same for every ID, except that for an ID outside the active set they end earlier. The ID stays in the address of the page, after the `#`, and in the history of the browser, so anything that sees the full address sees the ID. The scripts of the site that holds the page can read it too.

For the names, run `python3 validators.py /path/to/the/page` every five minutes. The Monad Foundation publishes [a list of all validators](https://docs.monad.xyz/node-ops/announcements#validator-monitoring-by-mf) with the state of their nodes. The script takes the ID, the name and whether the node runs the expected version, adds the time of the list and that version, and writes them into two small files beside the page. A name that holds an address in a common form, or something that looks like one, such as `Node:1`, is written empty. The check is simple and does not catch every address. Please don't copy the whole list to your site: the address and the place of every node are in it. The page loads the file for all validators, so in the log of your server the request for it is the same whatever ID somebody types. When the list is half an hour old or older, or stamped five minutes or more in the future, the page leaves the version out. It counts the age by the clock of the blocks or of your computer, whichever says older. By the blocks means the time of the block it read plus the time since, on whichever of two clocks says more. So a clock set back after a reading does not make the list younger, and neither does a new reading of the same block or a file that did not come. When the two counts are five minutes or more apart, it leaves the version out as well.

It loads nothing from elsewhere and calls only the public RPC. If your site has a content policy, allow these under `connect-src`:

```text
'self'
https://rpc.monad.xyz
https://rpc1.monad.xyz
https://rpc2.monad.xyz
https://rpc3.monad.xyz
https://rpc-mainnet.monadinfra.com
https://testnet-rpc.monad.xyz
https://rpc-testnet.monadinfra.com
```

`python3 test/policy-server.py` serves the page with exactly this policy.

## Limits

- If your restart takes longer than the pause, you lose blocks as you would without this. The script skips pauses shorter than `NEED`, but `NEED` is yours to measure.
- The schedule is computed from what the public RPC gives. Comparing two endpoints catches a server that is wrong alone in what both are asked: the stakes and the epoch, the authors of the blocks read, the times of the first, the middle and the last block of each group, and the newest block both have. If both give the same wrong data, it gets through. A newer block that only one of them names cannot be compared: it can only take pauses away, and a huge false number leaves no pauses at all.
- The ends of a pause are rounds of the schedule, taken on the safe side where the start of the next epoch is in doubt. The times and the lengths are a forecast from the length of the recent rounds, counted from the two bounds of the newest round (see below). The times of the day go from the time of the newest block both servers had. The page reads the chain only when you press Show pauses: an ID in the address after the `#` only fills in the form. The line under the table says when the reading ended and how long ago that was. A new press takes the old answer off the page at once. If the reading fails, the page shows no pauses and no command. The script waits for a round, not for a time.
- The script counts every round as at least 0.25 seconds. No rule of the protocol says so. On mainnet, in 272 random stretches of 640 blocks over the two days up to 20 December 2026, a round took 0.30 seconds or more on average.
- The script assumes that the clock of the node and the times of the blocks differ by less than two seconds, and it always counts these two seconds against the pause.
- It goes by the blocks proposed in the log and does not wait for them to be final.
- A terminal stopped with Ctrl-S and never let go keeps the script waiting before its last check, and your command does not run. The same happens when the script is stopped by a signal. Once your command has started, neither holds it.
- It checks neither the network nor the validator of the list. Check them yourself, and where the list came from. A list of another network is refused when its rounds are too far away, as they usually are. A list of another validator of the same network may pass.
- The newest round has two bounds. The late one is the round of the newest block both servers have, read by its number and checked by the two servers against each other, not by the clock of your device, moved on by the time since the later of the two servers first told a block as high. Where the authors leave more than one round for that block, the first of them counts, for both bounds. The countdown runs to this bound. The early one goes on from the same round. For every answer of the reading it adds a round for each block above the newest one of both, the fewest there can be, and the time since the question went out, and the highest result counts. A pause leaves the command and the list by it. The card shows the gap between the two, for example as "uncertain by 3 s or more". It holds the time that questions and answers spent on their way and the doubt about the length of a round. It does not hold what the page cannot see: a pace that has changed, rounds without a block just before the reading, or a sleep of the device during which its clock was set back. So a pause in the command can have begun already, and the script then skips it by the log. If both servers lag behind the network alike, the countdown is late by as much. If the newest ten blocks give no round, the reading fails as a whole and gives no pauses at all.
- The length of a round is measured over 900 recent blocks, or over 400 or 150 in the first minutes of an epoch. The RPC gives the times of blocks in whole seconds, so over 900 blocks the length is uncertain by about 0.4 %. The early bound counts with the shortest length that these times allow and the late one with the longest, which over 900 blocks puts the end of the countdown about a second later for every five minutes ahead. If the chain has slowed down since those blocks, the countdown can end before the pause starts. If it has become faster, a pause can end before the time shown. MONwin also answers when the network stood still among those 900 blocks for up to four and a half minutes. The length of a round then comes out too long, up to about twice, and with it the times and the lengths of the pauses, until the stop is no longer among the blocks that are measured. The script is not misled by that, since it counts rounds.
- The search for the first group of blocks starts from a block whose round is written in the code, `since` in `chain.js` and `pauses.py`. It goes at most 300,000 rounds past the place where that group would stand if every round since then had a block. At the pace of December 2026 that lasts for more than a year on mainnet and for about half a year on testnet. After that MONwin gives an error and no pauses, until `since` names a later block.
- The length of a pause is counted from 4 rounds after your last round before it to your next round, with the measured length of a round. It is the same on the card, in the table, on the strip and in `pauses.py`, and it is a forecast too.
- A clock of your device set forward after a reading makes the pauses look begun earlier, so the command drops them earlier. Setting the clock back does not bring them back. If the device sleeps and its clock is set back meanwhile, the page can count too little time. The countdown then ends late, and the page may not notice. Press Show pauses again.
- The script needs Linux, for `/proc/uptime`, and bash 5 or later, for `EPOCHREALTIME`.
- If a new version of the node changes the rule, this has to change too.

Made by [zim.one](https://zim.one), validator 109. This is not a tool of the Monad Foundation or Category Labs. MIT license.
