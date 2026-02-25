// ─── Network & Contract Config ────────────────────────────────────────────────
export const BASE_CHAIN_ID = 8453;

// Core tokens on Base
export const TOKENS = {
  WETH:   "0x4200000000000000000000000000000000000006",
  USDC:   "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  DAI:    "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
  cbBTC:  "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
  USDbC:  "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA",
} as const;

export type TokenSymbol = keyof typeof TOKENS;

// DEX Routers on Base
export const ROUTERS = {
  UNISWAP_V3:      "0x2626664c2603336E57B271c5C0b26F421741e481",
  AERODROME:       "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43",
  AERODROME_FACTORY: "0x420DD381b31aEf6683db6B902084cB0FFECe40Da",
} as const;

// Flash loan fee = 0.05% = 5 bps
export const AAVE_FLASH_LOAN_FEE_BPS = 5n;

// ─── Triangle Routes to Monitor ───────────────────────────────────────────────
// Each route is 3 legs. You can add more as you discover opportunities.
export const TRIANGLE_ROUTES: TriangleRoute[] = [
  {
    name: "WETH→USDC→DAI→WETH",
    legs: [
      { dex: "uniswapV3", tokenIn: "WETH",  tokenOut: "USDC", fee: 500  },
      { dex: "uniswapV3", tokenIn: "USDC",  tokenOut: "DAI",  fee: 100  },
      { dex: "uniswapV3", tokenIn: "DAI",   tokenOut: "WETH", fee: 500  },
    ],
  },
  {
    name: "USDC→WETH→USDbC→USDC",
    legs: [
      { dex: "uniswapV3", tokenIn: "USDC",  tokenOut: "WETH",  fee: 500 },
      { dex: "uniswapV3", tokenIn: "WETH",  tokenOut: "USDbC", fee: 500 },
      { dex: "aerodrome", tokenIn: "USDbC", tokenOut: "USDC",  fee: 0, stable: true },
    ],
  },
  {
    name: "WETH→USDC→cbBTC→WETH",
    legs: [
      { dex: "uniswapV3", tokenIn: "WETH",  tokenOut: "USDC",  fee: 500  },
      { dex: "uniswapV3", tokenIn: "USDC",  tokenOut: "cbBTC", fee: 3000 },
      { dex: "uniswapV3", tokenIn: "cbBTC", tokenOut: "WETH",  fee: 3000 },
    ],
  },
];

export interface SwapLegConfig {
  dex: "uniswapV3" | "aerodrome";
  tokenIn: TokenSymbol;
  tokenOut: TokenSymbol;
  fee: number;
  stable?: boolean;
}

export interface TriangleRoute {
  name: string;
  legs: SwapLegConfig[];
}

// ─── Bot Settings ─────────────────────────────────────────────────────────────
export const BOT_CONFIG = {
  // Minimum net profit in USD to execute a trade
  MIN_PROFIT_USD: 5,

  // Flash loan amount per route (in token units — 18 decimals for WETH, 6 for USDC)
  FLASH_LOAN_AMOUNTS: {
    WETH: BigInt("1000000000000000000"),  // 1 WETH
    USDC: BigInt("1000000000"),            // 1000 USDC
  } as Partial<Record<TokenSymbol, bigint>>,

  // Polling interval in milliseconds (Base produces a block ~every 2s)
  POLL_INTERVAL_MS: 2000,

  // Max gas price willing to pay (in gwei). Above this, skip execution.
  MAX_GAS_PRICE_GWEI: 5,

  // Gas limit for the arb transaction
  ARB_GAS_LIMIT: 500_000n,

  // Slippage tolerance per leg (in basis points)
  SLIPPAGE_BPS: 50, // 0.5%
} as const;
