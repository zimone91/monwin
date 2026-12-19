# MONwin: when to restart a Monad validator

A validator knows its turns in advance. Between two of its blocks there is a pause, and a restart that fits into the pause costs no block. This repository finds the pauses and lets the node wait for one.

We needed it for our own node. On 16 December 2026 we moved validator 109 to v0.17.1: the node stopped right after one of its blocks, was in sync again 77 seconds later, and had 331 seconds until its next turn. It lost nothing.

## What is here

| File | What it does |
|---|---|
| `index.html`, `page.css`, `page.js` | A page. Type a validator ID and see the pauses until the end of the epoch. Pick one, and the page plays a sound when it starts and when it ends. |
| `pauses.py` | The same list in the terminal. Needs Python 3 and nothing else. |
| `wait-for-pause.sh` | Runs on the node, waits until a pause starts, then returns. |
| `schedule.js`, `chain.js` | The calculation behind the page. |
| `sound.js` | The sound and the watch over a picked pause. |
| `validators.py` | Writes the names for the page. |

To open the page on your own computer, run `python3 -m http.server` in this folder and go to http://localhost:8000.

The page can also show the name of a validator and whether its node runs the version that the Foundation expects. Run `python3 validators.py` for that. Without it you see what the chain gives: the stake, the share and the commission.

## Use it

1. Take the list of pauses from the page or from `python3 pauses.py 109`. For testnet, add the network: `python3 pauses.py 132 testnet`.
2. Copy `wait-for-pause.sh` to the node. Read it first: it is short, and you will run it as root.
3. Open tmux on the node. The wait can take an hour, and a lost connection would end it. In the middle of an upgrade, a lost connection would leave the node stopped.
4. Paste the pauses and the command. For a plain restart:

```bash
PAUSES="131601362-131602431 131604765-131605913"
bash wait-for-pause.sh "$PAUSES" && systemctl restart monad-bft monad-execution monad-rpc
```

Leave out `monad-rpc` if your node does not run it.

**What stands after `&&` runs by itself when the pause starts.** You may be away by then, so it has to bring the node back without you. A command that only stops the node would leave it down.

For an upgrade, write a script that stops the node, installs the new version and starts it again, and put it in place of the restart. Try it on testnet. Read the release notes, prepare the config and download the packages before the wait, so that the stop stays short.

The numbers are rounds: your last one before the pause and your first one after it. The script reads the current round from the log of `monad-ledger-tail`, so that service has to run. It changes nothing on the machine. If the log shows no fresh round, or the list is over, it returns an error and the command after `&&` does not run.

Measure your own restart before you choose a pause. Ours took 41 seconds from stop to start, 32 of them for `monad-execution` to stop, and 77 seconds until the node was in sync. We only take pauses of four minutes and longer.

## The sound

Pick a pause on the page, on the strip or in the table. You will hear two short beeps a minute before the start, three rising notes at the start and two falling notes at the end. The tab may be in the background, but the computer has to be awake. On a phone, keep the page on the screen and the ringer on. An iPhone in silent mode plays the sound of a web page only if the page asks for it. This one does, and music from other apps stops while a pause is picked. We have not tried it on a phone yet.

The beeps and the last notes follow the forecast. The start does not. From half a minute before, the page asks the chain again, and it plays the notes only when your last round before the pause is four rounds back. So they can come a second or two late, but not before your block is out. If the public RPC does not answer, the page says so and gives no start signal.

The sound is for you, not for the node. The script needs no browser and no RPC, and it knows the exact round.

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

The stakes come from the staking precompile through the public RPC. The RPC does not tell the round of a block, so we take the authors of ten blocks in a row and look for the place in the schedule where they follow each other like that. This is also a check of the stakes: if one of them is wrong, even by one wei, the authors fit nowhere, and you get an error instead of wrong pauses. It covers the running epoch. For the next one there are no blocks to compare yet.

The stakes of the next epoch are fixed 5,000 rounds before it starts. So the schedule reaches to the end of the running epoch, and about 25 minutes before that the next one appears.

## How we checked it

On 17 December 2026 we compared the result with what the network did:

- Mainnet, the last 100 rounds of each of the 197 active validators on Watchtower. All 19,589 rounds belong to the validator we computed.
- Mainnet, epochs 2627 and 2628 from start to end. Every validator has as many rounds as in the Monad Monitor API, 100,507 in total.
- Mainnet, 89,970 rounds that our own full node recorded from epoch 2627 to 2629. The leader is right in every one, 552 missed rounds included.
- Testnet, the last 100 rounds of 11 validators on Watchtower. All match.
- Stake and commission of all 397 active validators of both networks are the same as in the Foundation's list.

`npm test` and `python3 -m unittest discover test` repeat the calculation on real stakes and rounds of both networks, without a connection. `npm test` also watches pauses in a pretend world: a chain that slows down, a server that is silent, a computer that has slept. The start signal must never come early there. The Python tests also check that no address gets into the list of names, and that a bad answer leaves the old list alone. `bash test/wait.test.sh` runs the waiting script against a pretend log. We ran it on Ubuntu 22.04 and 24.04.

## Put the page on a site

The page is static, there is nothing to build. Copy the element `<main class="rw">` from `index.html`, and beside it `page.css`, `page.js`, `chain.js`, `schedule.js`, `sound.js` and `wait-for-pause.sh`. All styles start with `.rw`, and the colours and fonts are variables at the top of `page.css`. The page keeps the validator ID after the `#` in its address.

For the names, run `python3 validators.py /path/to/the/page` every five minutes. The Monad Foundation publishes [a list of all validators](https://docs.monad.xyz/node-ops/announcements#validator-monitoring-by-mf) with the state of their nodes. The script takes the ID, the name and whether the version is the expected one, and writes them into two small files beside the page. Please don't copy the whole list to your site: the address and the place of every node are in it. The page loads the file for all validators, so your server does not learn which one somebody asks for. When the list is older than half an hour, the page leaves the version out.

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

- If your restart takes longer than the pause, you lose blocks as you would without this.
- The rounds are exact, the times are a forecast. Half an hour ahead they can be off by half a minute. The page reads the round again every five minutes, and the script waits for a round, not for a time.
- If a new version of the node changes the rule, this has to change too.

Made by [zim.one](https://zim.one), validator 109. This is not a tool of the Monad Foundation or Category Labs. MIT license.
