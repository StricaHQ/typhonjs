import { PlutusScriptType } from "../types";
import type { CardanoAddress, CollateralInput, Output, ProtocolParams } from "../types";
import { TransactionBodyItemType } from "../internal-types";
import { Transaction } from "./Transaction";

const noSubTransaction = (what: string): never => {
  throw new Error(`A sub-transaction has no ${what}`);
};

/**
 * A Dijkstra sub-transaction: built and signed on its own, then carried by a top-level
 * transaction (`Transaction.addSubTransaction`). Its body has no fee, collateral,
 * sub-transactions or starting account balance intervals (keys 2, 13, 16, 17, 23, 27), and it
 * doesn't balance on its own: the top-level transaction balances the batch and pays its fee.
 * It can require guards of the top-level transaction (key 24, `addRequiredTopLevelGuard`).
 *
 * `buildTransaction()` gives its id and the bytes of `[body, witness_set, auxiliary_data / nil]`,
 * signed with the witnesses added; the vkey witnesses sign its id. Plutus V1 to V3 scripts can't
 * run in a sub-transaction.
 */
export class SubTransaction extends Transaction {
  constructor({ protocolParams }: { protocolParams: ProtocolParams }) {
    super({ protocolParams, era: "dijkstra" });
  }

  protected encodeTransactionBody(args: {
    extraOutputs?: Array<Output>;
    scriptDataHash?: Uint8Array;
  }): unknown {
    const body = super.encodeTransactionBody(args) as Map<TransactionBodyItemType, unknown>;
    body.delete(TransactionBodyItemType.FEE);
    return body;
  }

  protected setPlutusLanguage(type: PlutusScriptType): void {
    if (type !== PlutusScriptType.PlutusScriptV4) {
      throw new Error(`A ${type} script can't run in a sub-transaction, only Plutus V4 can`);
    }
    super.setPlutusLanguage(type);
  }

  protected checkEraRules(): void {
    if (this.inputs.length === 0) {
      throw new Error("A sub-transaction must spend at least one input");
    }
    const { v1, v2, v3 } = this.plutusLanguages();
    if (v1 || v2 || v3) {
      throw new Error("Plutus V1 to V3 scripts can't run in a sub-transaction, only Plutus V4 can");
    }
    super.checkEraRules();
  }

  // its key 24 names guards of the top-level transaction, which checks them
  protected checkRequiredTopLevelGuards(): void {}

  calculateFee(): bigint {
    return noSubTransaction("fee, the top-level transaction pays it");
  }

  setFee(): void {
    noSubTransaction("fee, the top-level transaction pays it");
  }

  addCollateral(_input: CollateralInput): void {
    noSubTransaction("collateral, the top-level transaction puts it up");
  }

  setCollateralOutput(_output: Output | undefined): void {
    noSubTransaction("collateral return");
  }

  setTotalCollateral(_amount: bigint): void {
    noSubTransaction("total collateral");
  }

  addSubTransaction(): void {
    noSubTransaction("sub-transactions of its own");
  }

  addStartingAccountBalanceInterval(): void {
    noSubTransaction("starting account balance intervals, only a top-level transaction has");
  }

  prepareTransaction(_args: {
    inputs: unknown;
    changeAddress: CardanoAddress;
    collateralInputs?: unknown;
  }): Transaction {
    return noSubTransaction("balance of its own, the top-level transaction balances the batch");
  }

  paymentTransaction(): Transaction {
    return noSubTransaction("balance of its own, the top-level transaction balances the batch");
  }
}

export default SubTransaction;
