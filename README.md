# MONwin: when to restart a Monad validator

A validator that restarts at a random moment can miss its own blocks. Its turns are known in advance, though, and between two of them there is a pause. MONwin finds the pauses, and a small script on the node waits for one and runs your restart or upgrade in it. A restart that fits into the pause costs no block, as long as the data from the public RPC is right.

## What restarts cost

From 16 to 18 December 2026, 189 of the 197 validators of Monad mainnet moved to v0.17.1. In the 141 restarts that we could confirm:

- **110 of 141** validators missed at least one block.
- **527** blocks were missed.
- **146** of these misses could have been avoided by waiting for a pause, by our estimate. The median wait would have been 7 minutes.

<details>
<summary>How we counted</summary>

We count 141 restarts as confirmed: each is the only one we saw between the validator's old version and v0.17.1. The 146 blocks were missed by 72 validators that stopped only once, for up to four minutes, and had a long enough pause that began within the next four hours: at least 1.5 times as long as the stop, and at least a minute longer. Most of the other blocks, 327, were missed in stops longer than four minutes. Waiting would have saved few of those.

</details>

## Example: our own upgrade

On 16 December 2026 validator 109 moved to v0.17.1 in a pause of 5 minutes and 34 seconds and missed no block. We used the scripts that MONwin grew out of.

| UTC | What happened |
|---|---|
| 21:32 | We pasted the command. It checked the machine and waited. |
| 21:39:39 | Block 131406578, our last one before the pause. |
| 21:39:41 | The stop began. |
| 21:40:22 | v0.17.1 started, 41 seconds after the stop. |
| 21:40:58 | The node was in sync again, 77 seconds after the stop. |
| 21:45:13 | Block 131407684, our next one, already on v0.17.1. |

## Use it

1. Get the command for your validator. Run `python3 pauses.py 109`, or `python3 pauses.py 132 testnet` for testnet, and take the last two lines. Or use the page: run `python3 -m http.server --bind 127.0.0.1` in this folder, open http://localhost:8000 and type your ID.
2. Copy `wait-for-pause.sh` to the node and read it, because you will run it as root. `sha256sum wait-for-pause.sh` has to give `8a3af342ede6939c321758cba9a1f1f14f3e5b91ed3dca85c3f2316af87ee5b2`.
3. Open tmux on the node as root, in the folder of the script.
4. Check the network and the validator in the first line. Set `NEED` to the seconds your own restart takes until the node is in sync again, with room to spare: ours took 77, so we use 160. Then paste both lines:

```bash
# mainnet, validator 109
bash 'wait-for-pause.sh' NEED=160 "PAUSES=131601362-131602431 131604765-131605913" "RUN=systemctl restart monad-bft monad-execution monad-rpc"
```

Leave out `monad-rpc` if your node does not run it. For an upgrade, `RUN` is a script of your own. It has to stop the node, install the new version, start it, and go back to the old version if a step fails:

```bash
# mainnet, validator 109
bash 'wait-for-pause.sh' NEED=300 "PAUSES=131578300-131580316" "RUN=bash ./my-upgrade.sh"
```

**When you paste the line, you agree to the restart.** The script waits for the pause by the round in the log of your node and then runs `RUN` by itself. That can be at once, or hours later and without you. A plain restart does not check that the node is in sync, so look at the node afterwards. Read [the manual](MANUAL.md#use-it) before the first use. It says what an upgrade script needs, and what to do if the connection was lost or you do not know how a wait ended.

## How often a pause comes

The more stake, the rarer the pauses. A validator with 0.3 % of the stake has about 80 pauses of four minutes and longer a day, one with 0.5 % about 27, one with 0.75 % about 6 and one with 1 % about one. With 2 % there is hardly ever one.

## How it works

The number of a round and the stakes of the epoch decide who leads the round. MONwin reads the stakes from the public RPC and computes the leaders by the rule in the source of the node, [weighted_round_robin.rs](https://github.com/category-labs/monad-bft/blob/v0.17.1/monad-validator/src/weighted_round_robin.rs). On 17 December 2026 we compared it with 89,970 rounds that our own node had recorded: the leader was right in every one. The rest is in [the manual](MANUAL.md#how-it-works).

## Limits

- Do not restart by the times of the page or of `pauses.py`. They are a forecast. The script goes by the round itself, from the log of the node.
- If your restart takes longer than the pause, you lose blocks as you would without MONwin. `NEED` is yours to measure.
- MONwin compares two servers of the public RPC. The same wrong data from both gets through.
- The script assumes that a round takes at least 0.25 seconds, and that the clock of the node and the times of the blocks differ by less than two seconds. No rule of the protocol says so.
- MONwin may give no pauses while the network runs much slower than usual, and it gives none for about 50 seconds at the start of an epoch.
- The script needs Linux, bash 5 or later and the service `monad-ledger-tail`. It checks neither the network nor the validator of the list.

The rest are in [the manual](MANUAL.md#limits).

Made by [zim.one](https://zim.one), validator 109. This is not a tool of the Monad Foundation or Category Labs. MIT license.
