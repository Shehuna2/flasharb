import { PublicClient } from "viem";
import {
  TRIANGLE_ROUTES,
  TOKENS,
  BOT_CONFIG,
  AAVE_FLASH_LOAN_FEE_BPS,
  TriangleRoute,
  TokenSymbol,
} from "./config";
import { PriceMonitor } from "./priceMonitor";
import { logger } from "./logger";

// ─── Types ────────────────────────────────────────────────────────────────────
export interface ArbOpportunity {
  route: TriangleRoute;
  loanAmount: bigint;
  loanToken: TokenSymbol;
  finalAmountOut: bigint;
  grossProfit: bigint;
  flashLoanFee: bigint;
  estimatedGasCost: bigint;
  netProfit: bigint;
  legAmounts: bigint[];
  timestamp: number;
}

// ─── Arb Engine ───────────────────────────────────────────────────────────────
export class ArbEngine {
  private monitor: PriceMonitor;
  private client: PublicClient;

  constructor(client: PublicClient, monitor: PriceMonitor) {
    this.client = client;
    this.monitor = monitor;
  }

  /**
   * Check all configured triangle routes for profitability.
   * Returns sorted list of opportunities (best profit first).
   */
  async findOpportunities(): Promise<ArbOpportunity[]> {
    const opportunities: ArbOpportunity[] = [];

    for (const route of TRIANGLE_ROUTES) {
      const opp = await this.evaluateRoute(route);
      if (opp) {
        opportunities.push(opp);
      }
    }

    // Sort by net profit descending
    return opportunities.sort((a, b) =>
      Number(b.netProfit - a.netProfit)
    );
  }

  /**
   * Evaluate a single triangle route for profit.
   */
  private async evaluateRoute(route: TriangleRoute): Promise<ArbOpportunity | null> {
    const loanToken = route.legs[0].tokenIn;
    const loanAmount = BOT_CONFIG.FLASH_LOAN_AMOUNTS[loanToken];

    if (!loanAmount) {
      logger.warn(`No flash loan amount configured for ${loanToken}`);
      return null;
    }

    // Build legs for simulation (Uniswap V3 only for now; aerodrome handled separately)
    const legs = route.legs.map((leg) => ({
      tokenIn: leg.tokenIn,
      tokenOut: leg.tokenOut,
      fee: leg.fee,
    }));

    const { finalAmountOut, legAmounts } = await this.monitor.simulateTriangle(legs, loanAmount);

    if (finalAmountOut === 0n) {
      logger.debug(`Route ${route.name}: simulation failed or zero output`);
      return null;
    }

    // Flash loan fee
    const flashLoanFee = (loanAmount * AAVE_FLASH_LOAN_FEE_BPS) / 10000n;

    // Gross profit before gas
    const totalRepay = loanAmount + flashLoanFee;
    if (finalAmountOut <= totalRepay) {
      logger.debug(`Route ${route.name}: not profitable. out=${finalAmountOut}, repay=${totalRepay}`);
      return null;
    }

    const grossProfit = finalAmountOut - totalRepay;

    // Estimate gas cost in token terms
    const estimatedGasCost = await this.estimateGasCostInToken(loanToken);

    const netProfit = grossProfit - estimatedGasCost;

    if (netProfit <= 0n) {
      logger.debug(`Route ${route.name}: gas eats profit. gross=${grossProfit}, gas=${estimatedGasCost}`);
      return null;
    }

    const opp: ArbOpportunity = {
      route,
      loanAmount,
      loanToken,
      finalAmountOut,
      grossProfit,
      flashLoanFee,
      estimatedGasCost,
      netProfit,
      legAmounts,
      timestamp: Date.now(),
    };

    logger.info(`🔥 Opportunity found: ${route.name}`, {
      loanAmount: loanAmount.toString(),
      finalAmountOut: finalAmountOut.toString(),
      grossProfit: grossProfit.toString(),
      netProfit: netProfit.toString(),
    });

    return opp;
  }

  /**
   * Estimate gas cost denominated in the loan token.
   * Simplified: uses current gas price * fixed gas limit.
   * In production you'd convert to token value via price feed.
   */
  private async estimateGasCostInToken(token: TokenSymbol): Promise<bigint> {
    try {
      const gasPrice = await this.client.getGasPrice();
      const gasCostWei = gasPrice * BOT_CONFIG.ARB_GAS_LIMIT;

      // For WETH: gas cost is already in ETH/WETH
      if (token === "WETH") return gasCostWei;

      // For stables: approximate using ETH price ~$3000
      // In production: use a price oracle (Chainlink on Base)
      const ETH_PRICE_APPROX = 3000n;
      const decimals = token === "USDC" || token === "USDbC" ? 6n : 18n;
      const gasCostUSD = (gasCostWei * ETH_PRICE_APPROX) / BigInt(1e18);
      return gasCostUSD * 10n ** decimals / 1n;
    } catch {
      // Fallback: 0.5 gwei * 500k gas = 0.00025 ETH
      return 250_000_000_000_000n;
    }
  }

  /**
   * Calculate minimum amountOut for each leg with slippage applied.
   */
  calculateAmountsOutMin(legAmounts: bigint[]): bigint[] {
    return legAmounts.map((amount) => {
      const slippage = (amount * BigInt(BOT_CONFIG.SLIPPAGE_BPS)) / 10000n;
      return amount - slippage;
    });
  }
}
