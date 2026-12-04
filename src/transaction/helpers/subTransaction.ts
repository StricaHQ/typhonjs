import { CborNode, decodeAnnotated } from "@stricahq/cbors";
import { HashType } from "../../types";
import type { Input, ReferenceInput, SubTransactionUtxos, Token } from "../../types";
import { hash32 } from "../../utils/crypto";
import { fromHex, toHex } from "../../utils/bytes";
import { txInKey } from "../../utils/encoder";

/**
 * What a top-level transaction needs to know of a signed sub-transaction it carries, read from
 * the bytes as written. The bytes themselves go into body key 23 unchanged, so the
 * sub-transaction keeps its id and signatures.
 */
export type ParsedSubTransaction = {
  hash: string;
  bytes: Uint8Array;
  inputs: Array<Input>;
  referenceInputs: Array<ReferenceInput>;
  outputs: Array<{ amount: bigint; tokens: Array<Token> }>;
  mint: Array<Token>;
  withdrawals: bigint;
  refunds: bigint;
  deposits: bigint;
  donation: bigint;
  directDeposits: bigint;
  exUnits: { mem: bigint; steps: bigint };
  hasRedeemers: boolean;
  requiredTopLevelGuards: Array<string>;
};

// body keys a sub-transaction may not hold: fee, collateral, sub-transactions, starting intervals
const NOT_IN_SUB_TRANSACTION = [2, 13, 16, 17, 23, 27];

const fail = (message: string): never => {
  throw new Error(`Invalid sub-transaction: ${message}`);
};

const untag = (node: CborNode): CborNode =>
  node.kind === "tag" && Number(node.tag) === 258 ? node.child! : node;

const listOf = (node: CborNode | undefined): Array<CborNode> => {
  if (!node) return [];
  const list = untag(node);
  if (list.kind !== "array") fail("expected an array");
  return list.items!;
};

const entriesOf = (node: CborNode | undefined): Array<{ key: CborNode; value: CborNode }> => {
  if (!node) return [];
  if (node.kind !== "map") fail("expected a map");
  return node.entries!;
};

const int = (node: CborNode): bigint => {
  if (node.kind !== "uint" && node.kind !== "nint") fail("expected an integer");
  return BigInt(node.value as number | bigint);
};

const hex = (node: CborNode): string => {
  if (node.kind !== "bytes" || node.encoding.indefinite) fail("expected a byte string");
  return toHex(node.value as Uint8Array);
};

export const credentialKey = (type: HashType, hash: string): string =>
  `${type}#${hash.toLowerCase()}`;

const multiAsset = (node: CborNode): Array<Token> =>
  entriesOf(node).flatMap(({ key: policy, value: assets }) =>
    entriesOf(assets).map(({ key: assetName, value: amount }) => ({
      policyId: hex(policy),
      assetName: hex(assetName),
      amount: int(amount),
    }))
  );

const outputValue = (output: CborNode): { amount: bigint; tokens: Array<Token> } => {
  const value = output.kind === "map" ? output.at(1) : output.items?.[1];
  if (!value) return fail("output without a value");
  if (value.kind === "array") {
    return { amount: int(value.items![0]), tokens: multiAsset(value.items![1]) };
  }
  return { amount: int(value), tokens: [] };
};

const txIn = (node: CborNode) => {
  const [txId, index] = listOf(node);
  return { txId: hex(txId), index: Number(int(index)) };
};

const certificateValue = (certificate: CborNode): { deposit: bigint; refund: bigint } => {
  const items = listOf(certificate);
  const type = Number(int(items[0]));
  switch (type) {
    case 0:
    case 1:
      return fail(`certificate type ${type} is not valid in Dijkstra`);
    case 3:
      return fail(
        "a pool registration's deposit isn't in the certificate, typhonjs can't balance it"
      );
    case 7:
    case 16:
      return { deposit: int(items[2]), refund: 0n };
    case 11:
    case 12:
      return { deposit: int(items[3]), refund: 0n };
    case 13:
      return { deposit: int(items[4]), refund: 0n };
    case 8:
    case 17:
      return { deposit: 0n, refund: int(items[2]) };
    default:
      return { deposit: 0n, refund: 0n };
  }
};

/**
 * Reads a signed sub-transaction `[body, witness_set, auxiliary_data / nil]`. Every input and
 * reference input it names must be in `utxos`.
 */
export const parseSubTransaction = (
  signedSubTransaction: string | Uint8Array,
  utxos: SubTransactionUtxos
): ParsedSubTransaction => {
  const bytes =
    typeof signedSubTransaction === "string"
      ? fromHex(signedSubTransaction)
      : Uint8Array.from(signedSubTransaction);
  let root: CborNode;
  try {
    root = decodeAnnotated(bytes, { maxDepth: Infinity });
  } catch (error) {
    return fail(`not CBOR (${(error as Error).message})`);
  }
  if (root.kind !== "array" || root.items!.length !== 3) {
    fail("expected [body, witness_set, auxiliary_data / nil]");
  }
  const [body, witnessSet] = root.items!;
  if (body.kind !== "map" || witnessSet.kind !== "map") fail("expected a body and a witness set");

  const keys = body.entries!.map(({ key }) => Number(int(key)));
  const forbidden = keys.find((key) => NOT_IN_SUB_TRANSACTION.includes(key));
  if (forbidden !== undefined) fail(`body key ${forbidden} is not allowed in a sub-transaction`);
  if (listOf(body.at(0)).length === 0) fail("it spends no input");

  const resolve = <T extends { txId: string; index: number }>(
    pointers: Array<{ txId: string; index: number }>,
    resolved: Array<T>,
    what: string
  ): Array<T> =>
    pointers.map(({ txId, index }) => {
      const utxo = resolved.find((u) => txInKey(u.txId, u.index) === txInKey(txId, index));
      if (!utxo) {
        throw new Error(`The ${what} ${txId}#${index} of the sub-transaction is not in utxos`);
      }
      return utxo;
    });

  let deposits = 0n;
  let refunds = 0n;
  for (const certificate of listOf(body.at(4))) {
    const { deposit, refund } = certificateValue(certificate);
    deposits += deposit;
    refunds += refund;
  }
  for (const proposal of listOf(body.at(20))) {
    deposits += int(listOf(proposal)[0]);
  }

  const sum = (node: CborNode | undefined) =>
    entriesOf(node).reduce((total, { value }) => total + int(value), 0n);

  // Dijkstra takes redeemers only as a map [tag, index] => [data, [mem, steps]]
  const redeemers = witnessSet.at(5);
  if (redeemers && redeemers.kind !== "map") fail("redeemers must be a map");
  let mem = 0n;
  let steps = 0n;
  for (const { value } of entriesOf(redeemers)) {
    const [memory, cpu] = listOf(listOf(value)[1]);
    mem += int(memory);
    steps += int(cpu);
  }

  return {
    hash: toHex(hash32(body.bytes)),
    bytes,
    inputs: resolve(listOf(body.at(0)).map(txIn), utxos.inputs, "input"),
    referenceInputs: resolve(
      listOf(body.at(18)).map(txIn),
      utxos.referenceInputs ?? [],
      "reference input"
    ),
    outputs: listOf(body.at(1)).map(outputValue),
    mint: body.at(9) ? multiAsset(body.at(9)!) : [],
    withdrawals: sum(body.at(5)),
    refunds,
    deposits,
    donation: body.at(22) ? int(body.at(22)!) : 0n,
    directDeposits: sum(body.at(25)),
    exUnits: { mem, steps },
    hasRedeemers: entriesOf(redeemers).length > 0,
    requiredTopLevelGuards: entriesOf(body.at(24)).map(({ key }) => {
      const [type, hash] = listOf(key);
      return credentialKey(Number(int(type)) as HashType, hex(hash));
    }),
  };
};
