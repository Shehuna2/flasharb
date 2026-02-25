# ⚡ FlashArb — Triangular Arbitrage Bot on Base

A production-ready triangular arbitrage system using Aave V3 flash loans on Base network.
No capital required — profits are extracted from DEX price discrepancies using borrowed funds.

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│                  OFF-CHAIN BOT (TypeScript)       │
│                                                   │
│  PriceMonitor → ArbEngine → Executor             │
│  (fetch quotes)  (detect arb)  (submit tx)        │
└──────────────────────┬────────────────────────────┘
                       │ submits tx
┌──────────────────────▼────────────────────────────┐
│            ON-CHAIN SMART CONTRACT (Solidity)      │
│                                                    │
│  Aave Flash Loan → Swap A→B → Swap B→C → Swap C→A │
│  Assert profit >= minProfit                        │
│  Repay Loan + 0.05% fee → Profit stays in contract │
└────────────────────────────────────────────────────┘
```

---

## Quick Start

### Prerequisites
- [Foundry](https://getfoundry.sh/) — for smart contract
- [Node.js 18+](https://nodejs.org) — for the bot
- An Alchemy or QuickNode API key for Base mainnet
- A funded wallet (only needs ETH for gas — flash loans cover trade capital)

---

### 1. Clone & Install

```bash
# Install Foundry dependencies
cd flasharb
forge install OpenZeppelin/openzeppelin-contracts
forge install foundry-rs/forge-std

# Install bot dependencies
cd bot && npm install
```

---

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your values
```

---

### 3. Test the Contract (on a Base fork)

```bash
# Fork Base mainnet and run tests
forge test --fork-url $BASE_RPC_URL -vvv
```

Expected output:
```
[PASS] test_deployment()
[PASS] test_onlyOwnerCanArb()
[PASS] test_rejectsWrongLegCount()
[PASS] test_rejectsUnauthorizedFlashLoan()
[PASS] test_unprofitableArbReverts()
[PASS] test_withdraw()
```

---

### 4. Deploy the Contract

```bash
forge script script/Deploy.s.sol \
  --rpc-url $BASE_RPC_URL \
  --private-key $PRIVATE_KEY \
  --broadcast \
  --verify \
  --etherscan-api-key $BASESCAN_API_KEY
```

Copy the deployed address to your `.env` as `FLASH_ARB_CONTRACT`.

---

### 5. Run the Bot

```bash
cd bot
npm run dev    # development (ts-node)
# or
npm run build && npm start  # production
```

---

## Project Structure

```
flasharb/
├── contracts/
│   └── FlashArb.sol         # Main arb contract
├── test/
│   └── FlashArb.t.sol       # Foundry fork tests
├── script/
│   └── Deploy.s.sol         # Deployment script
├── bot/
│   └── src/
│       ├── index.ts          # Entry point — main loop
│       ├── config.ts         # Tokens, routes, settings
│       ├── priceMonitor.ts   # Fetch pool prices & quotes
│       ├── arbEngine.ts      # Detect profitable triangles
│       ├── executor.ts       # Simulate & submit txs
│       └── logger.ts         # Structured logging
├── foundry.toml
└── .env.example
```

---

## Adding New Triangle Routes

Edit `bot/src/config.ts` — add to the `TRIANGLE_ROUTES` array:

```typescript
{
  name: "WETH→USDC→NEW_TOKEN→WETH",
  legs: [
    { dex: "uniswapV3", tokenIn: "WETH",      tokenOut: "USDC",      fee: 500  },
    { dex: "uniswapV3", tokenIn: "USDC",      tokenOut: "NEW_TOKEN", fee: 3000 },
    { dex: "aerodrome", tokenIn: "NEW_TOKEN", tokenOut: "WETH",      fee: 0, stable: false },
  ],
}
```

Also add the token address to the `TOKENS` object at the top of `config.ts`.

---

## Key Settings (`config.ts`)

| Setting | Default | Description |
|---|---|---|
| `MIN_PROFIT_USD` | $5 | Skip opportunities below this |
| `FLASH_LOAN_AMOUNTS.WETH` | 1 WETH | Flash loan size per trade |
| `MAX_GAS_PRICE_GWEI` | 5 gwei | Skip if gas is higher |
| `SLIPPAGE_BPS` | 50 bps | 0.5% slippage tolerance |
| `ARB_GAS_LIMIT` | 500,000 | Gas limit for arb tx |

---

## Safety Properties

- **Atomic execution**: If any swap fails or profit is too low, the entire tx reverts. You lose gas but nothing else.
- **`onlyOwner`**: Only your wallet can trigger arbs or withdraw funds.
- **`ReentrancyGuard`**: Prevents re-entrancy attacks.
- **Flash loan auth check**: Only Aave pool can call `executeOperation`, and only when initiated by the contract itself.
- **Pre-flight simulation**: Bot simulates every tx via `eth_call` before submitting.

---

## Risks

- **Competition**: Other MEV bots compete for the same opportunities. Speed matters.
- **Gas spikes**: Always verify `netProfit > gasCost`. The bot does this automatically.
- **Slippage**: Large trades move prices. Keep loan amounts reasonable.
- **Smart contract bugs**: Always test on a fork before mainnet. Audit before scaling up.

---

## Monitoring

Logs are written to `bot/logs/arb.log` in JSON format. Key events:

```
🔥 Opportunity found — profitable triangle detected
🔬 Simulating arb — pre-flight eth_call
🚀 Submitting arb tx — tx sent to mempool
✅ Arb confirmed — tx mined, profit earned
❌ Arb reverted — on-chain revert (no capital lost)
```

---

## License

MIT
