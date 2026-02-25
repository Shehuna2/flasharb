import { PublicClient, parseAbi, Address } from "viem";
import { TOKENS, TokenSymbol } from "./config";
import { logger } from "./logger";

// ─── ABIs ─────────────────────────────────────────────────────────────────────
const UNISWAP_V3_POOL_ABI = parseAbi([
  "function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() external view returns (uint128)",
  "function token0() external view returns (address)",
  "function token1() external view returns (address)",
]);

const UNISWAP_V3_FACTORY_ABI = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool)",
]);

const UNISWAP_V3_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint160 sqrtPriceLimitX96) external returns (uint256 amountOut)",
]);

// ─── Constants ─────────────────────────────────────────────────────────────────
const UNISWAP_V3_FACTORY: Address = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD"; // Base
const UNISWAP_V3_QUOTER: Address  = "0x3d4e44Eb1374240CE5F1B136ea68B5D3dC01400d"; // Base QuoterV2

// ─── Types ─────────────────────────────────────────────────────────────────────
export interface PoolPrice {
  tokenIn: TokenSymbol;
  tokenOut: TokenSymbol;
  fee: number;
  amountOut: bigint;   // How much tokenOut you get for amountIn tokenIn
  amountIn: bigint;
  poolAddress: Address;
  sqrtPriceX96: bigint;
  liquidity: bigint;
  timestamp: number;
}

// ─── Price Monitor ─────────────────────────────────────────────────────────────
export class PriceMonitor {
  private client: PublicClient;
  private priceCache: Map<string, PoolPrice> = new Map();

  constructor(client: PublicClient) {
    this.client = client;
  }

  /**
   * Fetch quote for a single leg using Uniswap V3 Quoter.
   * Note: Quoter calls are static but gas-heavy — batch these or use slot0 for estimates.
   */
  async getQuote(
    tokenIn: TokenSymbol,
    tokenOut: TokenSymbol,
    fee: number,
    amountIn: bigint
  ): Promise<bigint> {
    try {
      const result = await this.client.readContract({
        address: UNISWAP_V3_QUOTER,
        abi: UNISWAP_V3_QUOTER_ABI,
        functionName: "quoteExactInputSingle",
        args: [
          TOKENS[tokenIn] as Address,
          TOKENS[tokenOut] as Address,
          fee,
          amountIn,
          0n, // no price limit
        ],
      });
      return result as bigint;
    } catch (err) {
      logger.warn(`Quote failed for ${tokenIn}→${tokenOut}`, { fee, error: String(err) });
      return 0n;
    }
  }

  /**
   * Get pool address from Uniswap V3 factory
   */
  async getPoolAddress(
    tokenA: TokenSymbol,
    tokenB: TokenSymbol,
    fee: number
  ): Promise<Address | null> {
    try {
      const pool = await this.client.readContract({
        address: UNISWAP_V3_FACTORY,
        abi: UNISWAP_V3_FACTORY_ABI,
        functionName: "getPool",
        args: [TOKENS[tokenA] as Address, TOKENS[tokenB] as Address, fee],
      });
      if (pool === "0x0000000000000000000000000000000000000000") return null;
      return pool as Address;
    } catch {
      return null;
    }
  }

  /**
   * Fetch pool state (sqrtPriceX96 + liquidity) from a Uniswap V3 pool
   */
  async getPoolState(poolAddress: Address): Promise<{
    sqrtPriceX96: bigint;
    liquidity: bigint;
  } | null> {
    try {
      const [slot0Result, liquidityResult] = await Promise.all([
        this.client.readContract({
          address: poolAddress,
          abi: UNISWAP_V3_POOL_ABI,
          functionName: "slot0",
        }),
        this.client.readContract({
          address: poolAddress,
          abi: UNISWAP_V3_POOL_ABI,
          functionName: "liquidity",
        }),
      ]);

      const [sqrtPriceX96] = slot0Result as [bigint, ...unknown[]];
      return { sqrtPriceX96, liquidity: liquidityResult as bigint };
    } catch {
      return null;
    }
  }

  /**
   * Simulate a full triangle and return the final output amount.
   * Uses Uniswap V3 Quoter for each leg sequentially.
   */
  async simulateTriangle(
    legs: Array<{ tokenIn: TokenSymbol; tokenOut: TokenSymbol; fee: number }>,
    amountIn: bigint
  ): Promise<{
    finalAmountOut: bigint;
    legAmounts: bigint[];
  }> {
    let current = amountIn;
    const legAmounts: bigint[] = [];

    for (const leg of legs) {
      const out = await this.getQuote(leg.tokenIn, leg.tokenOut, leg.fee, current);
      if (out === 0n) {
        return { finalAmountOut: 0n, legAmounts };
      }
      legAmounts.push(out);
      current = out;
    }

    return { finalAmountOut: current, legAmounts };
  }
}
