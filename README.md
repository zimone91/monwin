# MONwin: when to restart a Monad validator

A validator knows its turns in advance. Between two of its blocks there is a pause. A restart that fits into the pause costs no block, as long as the data from the public RPC is right. This repository finds the pauses and lets the node wait for one.

We needed it for our own node. On 16 December 2026 we moved validator 109 to v0.17.1: the node stopped right after one of its blocks, was in sync again 77 seconds later, and had 331 seconds until its next turn. It lost nothing.

## What is here

| File | What it does |
|---|---|
| `index.html`, `page.css`, `page.js` | A page. Type a validator ID and see the pauses as far ahead as the schedule is known. Pick one, and the page plays a sound a minute before it and when the chain shows that it has started. After that start signal, and as long as the sound keeps running, it also plays when the pause ends by the forecast. |
| `pauses.py` | The same calculation in the terminal. It lists the first 12 pauses ahead that are long enough in seconds, 4 minutes by default. Its last line, `PAUSES`, picks on its own among all the pauses ahead that are long enough: the first 12 with 657 rounds or more whose first round is still ahead, the ones that `wait-for-pause.sh` takes with `NEED=160`. On a slow chain the two lists can differ far from any start. That last line is what the command of the page holds when no pause is picked and the length is the same. Both check the pauses against the round at the moment they show them, counted from the newest round of their own reading, so the two commands can differ by a pause that starts within seconds. The tests check both on the same data. Needs Python 3 and nothing else. |
| `wait-for-pause.sh` | Runs on the node, waits until a pause starts, then returns. |
| `schedule.js`, `chain.js` | The calculation behind the page. |
| `sound.js` | The sound and the watch over a picked pause. |
| `validators.py` | Writes the names for the page. |

To open the page on your own computer, run `python3 -m http.server --bind 127.0.0.1` in this folder and go to http://localhost:8000.

The page can also show the name of a validator and whether its node runs the version that the Foundation expects. Run `python3 validators.py` for that. Without it you see what the chain gives: the stake, the share and the commission.

## Use it

1. Take the list of pauses from the page or from `python3 pauses.py 109`. For testnet, add the network: `python3 pauses.py 132 testnet`. The command holds only pauses of 657 rounds or more whose first round is still ahead, the ones the script takes with `NEED=160`: it takes a pause only before its start, and only if `NEED` fits before its end. With a smaller `NEED`, take shorter pauses from the table of the page or from the list of `pauses.py`. On a narrow screen the table hides their rounds, so take them from `pauses.py`. If you have picked a pause on the page, its command holds only that pause, or none if the pause is shorter than the length you chose, has fewer than 657 rounds or has begun by the forecast. The first line of the page's command names the network and the validator. Check them, because the script on the node does not.
2. Copy `wait-for-pause.sh` to the node. Read it first: it is short, and you will run it as root.
3. Open tmux on the node. The wait can take an hour, and a lost connection can end it. In the middle of an upgrade, it can leave the node stopped.
4. Paste the pauses and the command. For a plain restart:

```bash
PAUSES="131601362-131602431 131604765-131605913"
NEED=160 bash wait-for-pause.sh "$PAUSES" && systemctl restart monad-bft monad-execution monad-rpc
```

Leave out `monad-rpc` if your node does not run it. This restart starts the services again and does not check that the node is in sync.

`NEED` is how many seconds your command needs, from the moment the script returns until the node is in sync again. The default, 160, is our plain restart of 77 seconds with room to spare. An upgrade, a reboot or a long sync takes longer: measure it on your own node and set `NEED` to that, for example `NEED=300`. The script counts a round as 0.25 seconds (see Limits). It takes the first pause ahead that holds `NEED` and 17 rounds more, and skips shorter ones: 4 rounds for your last block to get out, 9 for the clocks (two seconds and a round) and 4 (a second) for the step to your command. At the start it checks once more, with the real age of the newest round in the log, counted up to the next millisecond, so a pause that only just fits can still be refused then. It returns 0 only when the pause has begun and `NEED` still fits into what is left of it, as long as the list is right, the assumptions under Limits hold, and nothing stops the script for more than a second between that last check and your command: the whole delay from its last look at the clock to your command has to fit into that second.

**What stands after `&&` runs by itself when the pause starts.** You may be away by then, so it has to bring the node back and check that it is in sync, without you. A command that only stops the node would leave it down, and a failed upgrade can leave it stopped too: try the way back on testnet first.

For an upgrade, write a script that stops the node, installs the new version and starts it again, and put it in place of the restart, with the `NEED` that it takes:

```bash
NEED=300 bash wait-for-pause.sh "$PAUSES" && bash my-upgrade.sh
```

Read the release notes, prepare the config and download the packages before the wait, so that the stop stays short.

The numbers are rounds: your last one before the pause and your first one after it. Where the start of the next epoch is not known exactly, a round that may be yours counts as yours. The script reads the round of the newest proposed block from the log of `monad-ledger-tail`, so that service has to run. For the script the pause has started when that round is at least 4 past your last round, whether or not your own block is in the log. It changes nothing on the machine. It returns an error, and the command after `&&` does not run, if the log shows no fresh round, the pairs of the list do not follow each other, no pause of the list is ahead and long enough, the pause it takes ends more than 60,000 rounds after the round in the log, the round does not come in time, or at the start the round in the log is no longer fresh or too little of the pause is left. It also refuses when it first sees the pause more than 60 rounds after your last round, however much of it is left: for `1000-2000`, round 1061 is too late. Once it has taken a pause, such an error ends the run. It does not go on to the next pause of the list.

Measure your own restart before you choose a pause. Ours took 41 seconds from stop to start, 32 of them for `monad-execution` to stop, and 77 seconds until the node was in sync. We only take pauses of four minutes and longer.

## The sound

Pick a pause on the page, on the strip or in the table. You will hear two short beeps a minute before the start, three rising notes at the start if the chain shows it in time (see below), and after that start signal, as long as the sound keeps running, two falling notes at the end. The two beeps also play at once when you pick, so you know that the sound works. Pick less than a minute before the start, and they are the only warning. The tab may be in the background, but the computer has to be awake. If the browser pauses the sound, the page drops the pick and says so: pick the pause again. On a phone, keep the page on the screen and the ringer on. An iPhone in silent mode plays the sound of a web page only if the page asks for it. This one asks for it while a pause is picked, through `navigator.audioSession` where the browser has it. We have not tried it on a phone yet.

The beeps and the last notes follow the forecast: the page sets them on the clock of the sound in advance. The start does not. From half a minute before, the page asks the chain again, and it starts the three notes as soon as an answer passes these checks. They sound a moment after that decision. Both RPC servers answer within 4 seconds, waits and second tries included, with the round of their newest block. Of the two blocks, the higher block has the higher round, at least as many rounds more as blocks and no earlier time, the two are at most 60 apart, and neither is more than 5 seconds old or ahead by the clock of your device. The older of the two rounds has to be at least 4 rounds past your last round before the pause, so that round is over, whether or not your block made it. The round now may be further on. Counted from each block at 0.25 seconds a round, with time to spare for the clocks, it has to be at most 60 rounds past your last round and more than 20 rounds before the end of the pause. So the notes can come some seconds late, but not before your last round is over, as long as the RPC answers right. Until an answer passes, there is no start signal. The page says that it is unsure when the answers do not fit. While the older round is not yet that far, it waits, and a pause that ends meanwhile ends without the three notes. Before it waits for the older round, it checks the round now: if that is already too far on, the wait ends there, with no start signal.

The sound is a hint for you. The script on the node is what decides: it needs no browser and no RPC, and it reads the round from the log of the node itself.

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

The stakes come from the staking precompile through the public RPC, from two endpoints picked at random, of different providers where the network has them. Mainnet has servers of three providers, and the two can both be from providers other than the Monad Foundation. On testnet both are servers of the Foundation. The epoch and the stakes are read at one block, 30 blocks behind the newest block of the slower server. The rounds, the authors and the length of a round come from that block and from older ones, and the newest round from the newest block that both servers have. If they do not both give its round, there are no pauses at all: nothing is estimated in its place. Whatever both servers give is compared first, before any server is asked again or replaced, and any difference is an error with no pauses. A server that fails gets a second try, then another one takes its place, and what was read before is not read again. A server that only leaves out the round of a block that needs one also gets a second try, then gives its place, and both read those blocks again. The two end up with one provider only when no server of another provider is left. A list of fewer than 100 validators is refused as suspiciously small, on mainnet and on testnet; on 20 December 2026 the active set had 197 validators on mainnet and 200 on testnet.

The round of a block comes from the block itself: the RPC gives it as `slotNumber`, and it counts only when both servers give the same one. The authors of ten blocks in a row have to lead these rounds by our schedule. This is a sample: wrong stakes can still give the right authors for ten blocks. It covers the running epoch. The next one has no blocks yet, so its stakes are checked only by comparing the two endpoints.

The next epoch starts 5,000 rounds after the round of the boundary block of the running one, block 50,000 × N − 1 of epoch N. The blocks after it still belong to the running epoch until the next one starts. Most servers give `slotNumber` only for the newest thousand blocks or so. While both servers still give it for the boundary block and the nine blocks around it, whose authors are checked as well, the start is known exactly from their data. After that, the page takes every start that the chain allows, from the round after that of the block it reads to the latest possible, and a round in between counts as yours when either set of stakes gives it to you. A pause can come out shorter that way, but not longer, as long as the data from the RPC is right.

The stakes of an epoch are fixed at the boundary block of the one before, 5,000 rounds before it starts. Until that block, the schedule reaches to the earliest round in which the next epoch can start. After it, the next epoch appears, about 25 minutes before it starts.

## How we checked it

On 17 December 2026 we compared the result with what the network did:

- Mainnet, the last 100 rounds of each of the 197 active validators on Watchtower. All 19,589 rounds belong to the validator we computed.
- Mainnet, epochs 2627 and 2628 from start to end. Every validator has as many rounds as in the Monad Monitor API, 100,507 in total.
- Mainnet, 89,970 rounds that our own full node recorded from epoch 2627 to 2629. The leader is right in every one, 552 missed rounds included.
- Testnet, the last 100 rounds of 11 validators on Watchtower. All match.
- Stake and commission of all 397 active validators of both networks are the same as in the Foundation's list.

On 20 December 2026, on mainnet: the author of each of the newest 200 blocks led the round that the RPC gives for it, by our schedule. Shifted by one round, only 2 of 200 matched, about what chance gives. At the borders of epochs 2645 to 2646 and 2646 to 2647, the new stakes took over exactly 5,000 rounds after the round of the boundary block.

Both lists are what we saw on those days. Without a connection, `npm test` and `python3 -m unittest discover test` repeat the calculation on real stakes and rounds of both networks. `npm test` also repeats it on the calls of the end of epoch 2646, as mainnet answered them, in `test/fixtures/`. It runs the page and both programs against a pretend RPC too: servers that lag, give wrong stakes or rounds, an empty or a short answer, an answer about another block or a redirect, and the end of an epoch whose round a server does not give. In most of these tests each pause is checked against the chain of the pretend RPC, which is a model: no round of the validator inside it, and a round that is or may be its own at each end. Where the start of the next epoch is in doubt, an end may be a round in doubt, as long as at least one of the two sets of stakes gives it to the validator. The JavaScript and the Python answers have to be the same. It watches pauses in a pretend world, too: a chain that slows down, a server that is silent or runs ahead, a computer that has slept. The start signal must never come early there. The Python tests check that the addresses of their examples do not get into the list of names, that two runs do not spoil it, and that a bad or an older answer leaves the old list alone. `bash test/wait.test.sh` runs the waiting script against a pretend log. We ran it on Ubuntu 22.04 and 24.04, and the other tests with Node 22.23.1 and Python 3.9.6 on macOS. `npm test` needs Node 22 or later.

## Put the page on a site

The page is static, there is nothing to build. Copy the element `<main class="rw">` from `index.html` into your page, with `<link rel="stylesheet" href="page.css">` in the head and `<script type="module" src="page.js"></script>` after the element. Put `page.css`, `page.js`, `chain.js`, `schedule.js`, `sound.js` and `wait-for-pause.sh` beside the page. All styles start with `.rw`, and the colours and fonts are variables at the top of `page.css`.

The page reads the whole list of validators and never asks about the ID you typed alone. Its requests are the same for every ID with two exceptions: for an ID outside the active set they end earlier, and a picked pause changes when the page asks again. The ID stays in the address of the page, after the `#`, and in the history of the browser, so anything that sees the full address sees the ID. The scripts of the site that holds the page can read it too.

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
- The schedule is computed from what the public RPC gives. Comparing two endpoints catches a server that is wrong alone. If both give the same wrong data, it gets through.
- The ends of a pause are rounds of the schedule, taken on the safe side where the start of the next epoch is in doubt. The times and the lengths are a forecast from the length of the recent rounds. The page tries to read the chain again every five minutes while its tab is visible or a pause is picked. It begins no such reading within 45 seconds of the start of a picked pause by the forecast, though one that began before can still end then. The script waits for a round, not for a time.
- When a new reading fails, the page drops the picked pause and its sound, and shows no command until a reading succeeds. A new reading that gives another round or time for a block read before fails as well. Then pick the pause again. This holds for the reading every five minutes. The start signal goes by the newest blocks of both servers alone. When the page cannot read them, the pause stays picked, but there is no start signal until it can. When the page reads the rounds near the start again and that fails, it says that it is unsure, and a later answer about the newest blocks can still give the signal. Such a reading can also come back too late to be written, and then the page stays as it was.
- The script counts every round as at least 0.25 seconds. No rule of the protocol says so. On mainnet, in 272 random stretches of 640 blocks over the two days up to 20 December 2026, a round took 0.30 seconds or more on average.
- The script assumes that the clock of the node and the times of the blocks differ by less than two seconds, and it always counts these two seconds against the pause.
- It goes by the blocks proposed in the log and does not wait for them to be final.
- It checks neither the network nor the validator of the list. Check them yourself, and where the list came from. A list of another network is refused when its rounds are too far away, as they usually are. A list of another validator of the same network may pass.
- While a pause is picked, the page waits on the clock of the sound, also between its requests to the RPC. If the browser puts the sound to sleep, those waits and the readings of the watch stop too, and the page drops the pick. Then the waits are ordinary again, and a question that is called off ends its requests and its waits at once.
- The start signal trusts the clock of your device to within 5 seconds, and it counts a round as at least 0.25 seconds, as the script does. Its check that your last round is over goes by the rounds that the servers give, not by the clock. Its checks that it is not too late go by the clock, and a clock that is off can pass them when the newest blocks lag by as much. With a clock that you do not trust, do not rely on the start signal.
- The newest round is that of the newest block both servers have, checked by the two servers against each other, not by the clock of your device. If both lag behind the network alike, the countdown is late by as much. Without that round from both, the reading fails as a whole and gives no pauses at all.
- A clock of your device set forward after a reading makes the pauses look begun earlier, so the command drops them earlier. This lasts until the next reading, five minutes at most. The start signal refuses such a clock.
- The script needs Linux, for `/proc/uptime`, and bash 5 or later, for `EPOCHREALTIME`.
- If a new version of the node changes the rule, this has to change too.

Made by [zim.one](https://zim.one), validator 109. This is not a tool of the Monad Foundation or Category Labs. MIT license.
