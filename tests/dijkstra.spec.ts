import { readFileSync } from "node:fs";
import { CborTag, decode, decodeAnnotated, encode } from "@stricahq/cbors";
import { describe, expect, it } from "vitest";
import {
  NativeScriptFactory,
  SubTransaction,
  Transaction,
  address as A,
  types,
  utils,
} from "../src";
import type {
  Credential,
  Input,
  Output,
  PlutusScript,
  ProtocolParams,
  Redeemer,
} from "../src/types";
import {
  encodeLanguageViews,
  encodeProtocolParamUpdate,
  getPlutusScriptHash,
} from "../src/utils/encoder";
import { blake2b256 } from "./helpers/decode";
import * as scenarios from "./helpers/scenarios";
import * as stub from "./stub";

const { fromHex, toHex } = utils;
const { HashType, PlutusScriptType, CertificateType } = types;

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const cli = fixture("cli-dijkstra.json");

const params: ProtocolParams = {
  ...stub.pParams,
  languageView: { ...stub.pParams.languageView, PlutusScriptV4: cli.plutusV4CostModel },
};
const dijkstra = () => new Transaction({ protocolParams: params, era: "dijkstra" });
const conway = () => new Transaction({ protocolParams: params });

const v4Script: PlutusScript = { cborHex: cli.v4Script, type: PlutusScriptType.PlutusScriptV4 };
const v4Cred = (): Credential => ({
  hash: fromHex(cli.v4ScriptHash),
  type: HashType.SCRIPT,
  plutusScript: v4Script,
});
const sigCred = (): Credential => ({
  hash: fromHex(cli.sigScriptHash),
  type: HashType.SCRIPT,
  nativeScript: { pubKeyHash: cli.sigScriptKeyHash },
});
const keyCred = (hash: string): Credential => ({ hash: fromHex(hash), type: HashType.ADDRESS });
const rewardAccount = (bech32: string) => utils.getAddressFromString(bech32) as A.RewardAddress;
// cardano-cli's --guard-execution-units (100,200) is (steps, memory)
const cliRedeemer = (): Redeemer => ({ plutusData: 0, exUnits: { mem: 200, steps: 100 } });

const cliOutput = (): Output => ({
  address: utils.getAddressFromString(scenarios.cip19[11]),
  amount: 5000000n,
  tokens: [],
});
const keyInput = (txIdByte: string, index: number, amount: bigint, extra: Partial<Input> = {}) => ({
  txId: txIdByte.repeat(32),
  index,
  amount,
  tokens: [],
  address: stub.UTXOs[0].address,
  ...extra,
});
const fakeWitness = (byte: number) => ({
  publicKey: new Uint8Array(32).fill(byte),
  signature: new Uint8Array(64),
});

const tree = (payload: string) => decodeAnnotated(fromHex(payload), { maxDepth: Infinity });
const bodyBytes = (payload: string, key: number) => toHex(tree(payload).at(0)!.at(key)!.bytes);
const witnessBytes = (payload: string, key: number) => toHex(tree(payload).at(1)!.at(key)!.bytes);
const bodyKeys = (payload: string) =>
  tree(payload)
    .at(0)!
    .entries!.map(({ key }) => Number(key.value));
// a decoded value with the set tag 258 taken off, so a tagged and an untagged set compare equal
const untag = (value: unknown): unknown =>
  value instanceof CborTag && Number(value.tag) === 258 ? value.value : value;
const bodyValue = (payload: string, key: number) => untag(decode(fromHex(bodyBytes(payload, key))));
const witnessValue = (payload: string, key: number) =>
  untag(decode(fromHex(witnessBytes(payload, key))));

// the transaction cardano-cli built for a fixture, with its fixed input, output, fee, collateral
const likeCli = (build: (tx: Transaction) => void) => {
  const tx = dijkstra();
  tx.addInput(keyInput("ab", 0, 10000000n));
  tx.addOutput(cliOutput());
  build(tx);
  tx.setFee(200000n);
  return tx.buildTransaction().payload;
};
const withCollateral = (tx: Transaction) => tx.addCollateral({ ...keyInput("cd", 0, 5000000n) });

const payment = (tx: Transaction) => {
  tx.addOutput({ address: stub.receiverAddress, amount: 5000000n, tokens: [] });
  return tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress });
};

describe("era", () => {
  it("defaults to conway, the 4-element transaction", () => {
    expect(conway().era).toBe("conway");
    const implicit = payment(conway()).buildTransaction();
    const explicit = payment(
      new Transaction({ protocolParams: params, era: "conway" })
    ).buildTransaction();
    expect(explicit).toEqual(implicit);
    expect(implicit.payload.slice(0, 2)).toBe("84");
  });

  it("writes [body, witnesses, auxiliary data] in Dijkstra and sizes the fee on it", () => {
    const c = payment(conway());
    const d = payment(dijkstra());
    // one byte less, the is_valid flag: 44 lovelace less fee, 44 more change
    expect(d.getFee()).toBe(c.getFee() - 44n);
    for (const tx of [c, d]) tx.addWitness(fakeWitness(1));
    const conwayTx = decode(fromHex(c.buildTransaction().payload)) as Array<unknown>;
    const dijkstraTx = decode(fromHex(d.buildTransaction().payload)) as Array<unknown>;
    expect(conwayTx).toHaveLength(4);
    expect(conwayTx[2]).toBe(true);
    expect(dijkstraTx).toHaveLength(3);
    expect(dijkstraTx[2]).toBe(null);
    // the fee is the signed transaction's own size: 44 * bytes + 155381
    const signed = d.buildTransaction().payload.length / 2;
    expect(d.getFee()).toBe(44n * BigInt(signed) + 155381n);
  });

  it("keeps the era in paymentTransaction", () => {
    const tx = dijkstra().paymentTransaction({
      inputs: [stub.UTXOs[0]],
      outputs: [{ address: stub.receiverAddress, amount: 5000000n, tokens: [] }],
      changeAddress: stub.changeAddress,
      ttl: 1000,
    });
    expect(tx.era).toBe("dijkstra");
    expect(decode(fromHex(tx.buildTransaction().payload))).toHaveLength(3);
  });

  it("keeps the auxiliary data as the last element in Dijkstra", () => {
    const tx = dijkstra();
    tx.setAuxiliaryData(scenarios.metadata);
    payment(tx);
    const [, , aux] = decode(fromHex(tx.buildTransaction().payload)) as Array<unknown>;
    expect(aux).toBeInstanceOf(CborTag);
    expect(Number((aux as CborTag).tag)).toBe(259);
  });

  it("throws on certificate types 0 and 1 in Dijkstra only", () => {
    const stakeCredential = scenarios.stakeCred;
    for (const type of [
      CertificateType.STAKE_REGISTRATION,
      CertificateType.STAKE_DE_REGISTRATION,
    ]) {
      const certificate = { type, cert: { stakeCredential } } as types.Certificate;
      expect(() => dijkstra().addCertificate(certificate)).toThrow(
        `Certificate type ${type} is not valid in Dijkstra`
      );
      expect(() => conway().addCertificate(certificate)).not.toThrow();
    }
    const tx = dijkstra();
    tx.addCertificate({
      type: CertificateType.STAKE_KEY_REGISTRATION,
      cert: { stakeCredential, deposit: 2000000n },
    });
    payment(tx);
    expect(bodyValue(tx.buildTransaction().payload, 4)).toEqual([
      [7, [0, stakeCredential.hash], 2000000],
    ]);
  });

  it("rejects an unknown era and Dijkstra features on a Conway transaction", () => {
    expect(() => new Transaction({ protocolParams: params, era: "babbage" as types.Era })).toThrow(
      "Unknown era babbage"
    );
    const account = rewardAccount(cli.stakeAddresses.a2);
    const needs = 'needs era "dijkstra"';
    expect(() => conway().addDirectDeposit(account, 1n)).toThrow(needs);
    expect(() => conway().addAccountBalanceInterval(account, { exactValue: 0n })).toThrow(needs);
    expect(() => conway().addStartingAccountBalanceInterval(account, { exactValue: 0n })).toThrow(
      needs
    );
    expect(() => conway().addSubTransaction(cli.subTransaction.cborHex, { inputs: [] })).toThrow(
      needs
    );
    expect(() => conway().addRequiredTopLevelGuard(keyCred(cli.sigScriptKeyHash))).toThrow(needs);
    expect(() => conway().addGuard(sigCred())).toThrow(needs);
    const keyGuard = { guard: { keyHash: cli.sigScriptKeyHash } };
    expect(() =>
      conway().addMint({
        policyId: toHex(new NativeScriptFactory(keyGuard).policyId()),
        assets: [{ assetName: "01", amount: 1n }],
        nativeScript: { any: [{ pubKeyHash: cli.sigScriptKeyHash }, keyGuard] },
      })
    ).toThrow(`A guard native script ${needs}`);
    expect(() => conway().addOutput({ ...cliOutput(), nativeScript: keyGuard })).toThrow(needs);
    expect(() => conway().addOutput({ ...cliOutput(), plutusScript: v4Script })).toThrow(needs);
    expect(() =>
      conway().addMint({
        policyId: cli.v4ScriptHash,
        assets: [{ assetName: "01", amount: 1n }],
        plutusScript: v4Script,
        redeemer: cliRedeemer(),
      })
    ).toThrow(needs);
    const proposal = (protocolParamUpdate: types.ProtocolParamUpdate) => ({
      deposit: 100000000000n,
      rewardAccount: account.getBytes(),
      anchor: scenarios.anchor,
      govAction: {
        type: types.GovActionType.PARAM_CHANGE_ACTION as const,
        action: { prevActionId: null, protocolParamUpdate, policyHash: null },
      },
    });
    expect(() => conway().addProposalProcedure(proposal({ maxRefScriptSizePerTx: 1 }))).toThrow(
      `A parameter change of key 35 ${needs}`
    );
    // Conway's cost_models takes languages 3 to 255, so the V4 cost model can be proposed there
    expect(() =>
      conway().addProposalProcedure(proposal({ costMdls: { plutusV4: [1] } }))
    ).not.toThrow();
    expect(() => conway().addProposalProcedure(proposal({ minFeeA: 45n }))).not.toThrow();
  });
});

describe("Plutus V4", () => {
  const mint = () => ({
    policyId: cli.v4ScriptHash,
    assets: [{ assetName: "01", amount: 1n }],
    plutusScript: v4Script,
    redeemer: cliRedeemer(),
  });

  it("hashes a V4 script with prefix 4", () => {
    expect(toHex(getPlutusScriptHash(v4Script))).toBe(cli.v4ScriptHash);
  });

  it("puts V4 scripts in witness key 8 and runs a V4 mint", () => {
    const tx = dijkstra();
    tx.addMint(mint());
    withCollateral(tx);
    tx.addOutput({
      ...cliOutput(),
      tokens: [{ policyId: cli.v4ScriptHash, assetName: "01", amount: 1n }],
    });
    tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress });
    const { payload } = tx.buildTransaction();
    expect(witnessValue(payload, 8)).toEqual([fromHex("450102002499")]);
    expect(
      tree(payload)
        .at(1)!
        .entries!.map(({ key }) => Number(key.value))
        .sort()
    ).toEqual([5, 8]);
    expect(witnessValue(payload, 5)).toEqual(
      new Map([
        [
          [1, 0],
          [0, [200, 100]],
        ],
      ])
    );
    expect(tx.isPlutusTransaction()).toBe(true);
  });

  it("writes a V4 reference script with tag 4", () => {
    const tx = dijkstra();
    tx.addOutput({ ...cliOutput(), amount: 10000000n, plutusScript: v4Script });
    tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress });
    const output = tree(tx.buildTransaction().payload).at(0)!.at(1)!.items![0];
    // #6.24(h'820446450102002499'): [4, script bytes]
    expect(toHex(output.at(3)!.bytes)).toBe("d81849820446450102002499");
  });

  it("keys the V4 language view 3, after V2 and V3 and before V1's byte string key", () => {
    const lv = params.languageView!;
    expect(toHex(encodeLanguageViews(lv, false, false, false, true))).toBe(
      `a103${toHex(encode(lv.PlutusScriptV4))}`
    );
    const view = decodeAnnotated(encodeLanguageViews(lv, true, true, true, true));
    expect(view.entries!.map(({ key }) => toHex(key.bytes))).toEqual(["01", "02", "03", "4100"]);
  });

  it("names a missing V4 cost model", () => {
    const tx = new Transaction({ protocolParams: stub.pParams, era: "dijkstra" });
    tx.addMint(mint());
    expect(() =>
      tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress })
    ).toThrow("languageView.PlutusScriptV4");
  });
});

describe("guards", () => {
  // what each fixture's transaction says beyond its input, output and fee
  const sameAsCli = (payload: string, cliHex: string) => {
    expect(bodyValue(payload, 14)).toEqual(bodyValue(cliHex, 14));
    expect(bodyBytes(payload, 11)).toBe(bodyBytes(cliHex, 11));
    expect(witnessBytes(payload, 5)).toBe(witnessBytes(cliHex, 5));
    expect(witnessValue(payload, 8)).toEqual(witnessValue(cliHex, 8));
    expect(witnessValue(payload, 1)).toEqual(witnessValue(cliHex, 1));
  };

  it("matches cardano-cli for a V4 guard at position 0: key 14, redeemer, script data hash", () => {
    const payload = likeCli((tx) => {
      tx.addGuard(v4Cred(), cliRedeemer());
      tx.addGuard(sigCred());
      tx.addRequiredSigner(scenarios.cred("ff".repeat(28)));
      withCollateral(tx);
    });
    sameAsCli(payload, cli.guardsKeyFirst.cborHex);
  });

  it("matches cardano-cli for a V4 guard at position 1, the order guards are written in", () => {
    const payload = likeCli((tx) => {
      tx.addGuard(sigCred());
      tx.addGuard(v4Cred(), cliRedeemer());
      tx.addGuard(keyCred(`${"00".repeat(27)}0a`));
      withCollateral(tx);
    });
    sameAsCli(payload, cli.guardsScriptFirst.cborHex);
    expect(witnessValue(payload, 5)).toEqual(
      new Map([
        [
          [6, 1],
          [0, [200, 100]],
        ],
      ])
    );
  });

  it("counts key guards in a guard redeemer's index", () => {
    const tx = dijkstra();
    tx.addRequiredSigner(scenarios.cred("ff".repeat(28)));
    tx.addGuard(keyCred("ee".repeat(28)));
    tx.addGuard(v4Cred(), cliRedeemer());
    expect(tx.getRedeemers().map(({ tag, index }) => [tag, index])).toEqual([[6, 2]]);
  });

  it("writes plain key hashes while every guard is a key hash, in the order added", () => {
    const payload = likeCli((tx) => {
      tx.addGuard(keyCred("ff".repeat(28)));
      tx.addRequiredSigner(scenarios.cred(`${"00".repeat(27)}0a`));
    });
    expect(bodyBytes(payload, 14)).toBe(`82581c${"ff".repeat(28)}581c${"00".repeat(27)}0a`);
    // the same two keys cardano-cli writes as credentials
    expect(
      (bodyValue(cli.guardsKeysOnly.cborHex, 14) as Array<[number, Uint8Array]>).map(([, hash]) =>
        toHex(hash)
      )
    ).toEqual([`${"00".repeat(27)}0a`, "ff".repeat(28)]);
  });

  it("writes every guard as a credential once one is a script", () => {
    const tx = dijkstra();
    tx.addGuard(keyCred("ff".repeat(28)));
    tx.addGuard(sigCred());
    payment(tx);
    expect(bodyBytes(tx.buildTransaction().payload, 14)).toBe(
      `828200581c${"ff".repeat(28)}8201581c${cli.sigScriptHash}`
    );
    expect([...tx.getRequiredNativeScriptWitnesses().keys()]).toEqual([cli.sigScriptKeyHash]);
    expect(witnessValue(tx.buildTransaction().payload, 1)).toEqual([
      [0, fromHex(cli.sigScriptKeyHash)],
    ]);
  });

  it("is a required signer on a Conway transaction", () => {
    const signer = scenarios.cred("ff".repeat(28));
    const viaGuard = conway();
    viaGuard.addGuard(signer);
    const viaSigner = conway();
    viaSigner.addRequiredSigner(signer);
    expect(payment(viaGuard).buildTransaction()).toEqual(payment(viaSigner).buildTransaction());
  });

  it("rejects guards the ledger can't run", () => {
    const v3: Credential = {
      hash: getPlutusScriptHash(stub.plutusScriptV3S1),
      type: HashType.SCRIPT,
      plutusScript: stub.plutusScriptV3S1,
    };
    expect(() => dijkstra().addGuard(v3, cliRedeemer())).toThrow("must be PlutusScriptV4");
    expect(() => dijkstra().addGuard(v4Cred())).toThrow("needs a redeemer");
    expect(() => dijkstra().addGuard(keyCred("ff".repeat(28)), cliRedeemer())).toThrow(
      "has a redeemer but no Plutus script credential"
    );
    expect(() => dijkstra().addGuard(sigCred(), cliRedeemer())).toThrow(
      "has a redeemer but no Plutus script credential"
    );
    const tx = dijkstra();
    tx.addGuard(sigCred());
    expect(() => tx.addGuard(sigCred())).toThrow("is already added");
  });
});

describe("native guard scripts", () => {
  const golden = fixture("cli-native-guard.json");
  const key = cli.sigScriptKeyHash;
  const v4Hash = cli.v4ScriptHash;
  const keyGuard = { guard: { keyHash: key } };
  const sigGuard = { guard: { scriptHash: golden.sigScriptHash } };
  const policyId = (nativeScript: types.NativeScript) =>
    toHex(new NativeScriptFactory(nativeScript).policyId());
  const mintOne = (nativeScript: types.NativeScript) => ({
    policyId: policyId(nativeScript),
    assets: [{ assetName: "01", amount: 1n }],
    nativeScript,
  });
  // witness key 1 as a set, whatever order the scripts are written in
  const nativeWitnesses = (payload: string) =>
    (witnessValue(payload, 1) as Array<unknown>).map((script) => toHex(encode(script))).sort();

  it("hashes guard scripts as cardano-cli does, built directly or from its JSON", () => {
    expect(golden.sigScriptHash).toBe(cli.sigScriptHash);
    expect(policyId(keyGuard)).toBe(golden.policyIds.keyGuard);
    expect(policyId({ guard: { scriptHash: v4Hash } })).toBe(golden.policyIds.scriptGuard);
    expect(policyId({ all: [{ pubKeyHash: key }, { guard: { scriptHash: v4Hash } }] })).toBe(
      golden.policyIds.nested
    );
    expect(policyId(sigGuard)).toBe(golden.policyIds.sigGuard);
    const fromCli = NativeScriptFactory.fromCliJSON({
      type: "all",
      scripts: [
        { type: "sig", keyHash: key },
        { type: "guard", credential: { scriptHash: v4Hash } },
      ],
    });
    expect(toHex(fromCli.policyId())).toBe(golden.policyIds.nested);
    expect(fromCli.json()).toEqual({
      all: [{ pubKeyHash: key }, { guard: { scriptHash: v4Hash } }],
    });
    // [1, [[0, key], [6, [1, script hash]]]]
    expect(toHex(fromCli.cbor())).toBe(`8201828200581c${key}82068201581c${v4Hash}`);
  });

  it("matches cardano-cli minting under a key guard, the key a guard of the transaction", () => {
    const payload = likeCli((tx) => {
      tx.addMint(mintOne(keyGuard));
      tx.addGuard(keyCred(key));
    });
    const cliHex = golden.mintKeyGuard.cborHex;
    expect(bodyBytes(payload, 9)).toBe(bodyBytes(cliHex, 9));
    expect(witnessValue(payload, 1)).toEqual(witnessValue(cliHex, 1));
    // cardano-cli writes the one key guard as a credential, typhonjs as a plain key hash
    expect(bodyValue(cliHex, 14)).toEqual([[0, fromHex(key)]]);
    expect(bodyValue(payload, 14)).toEqual([fromHex(key)]);
  });

  it("matches cardano-cli minting under a guard on a native script that is itself a guard", () => {
    const payload = likeCli((tx) => {
      tx.addMint(mintOne(sigGuard));
      tx.addGuard(sigCred());
    });
    const cliHex = golden.mintScriptGuard.cborHex;
    expect(bodyBytes(payload, 9)).toBe(bodyBytes(cliHex, 9));
    expect(bodyValue(payload, 14)).toEqual(bodyValue(cliHex, 14));
    expect(nativeWitnesses(payload)).toEqual(nativeWitnesses(cliHex));
  });

  it("needs no signature of the key it guards on", () => {
    const tx = dijkstra();
    tx.addMint(mintOne(keyGuard));
    expect([...tx.getRequiredNativeScriptWitnesses().keys()]).toEqual([]);
  });

  it("can be held by an output as a reference script", () => {
    const payload = likeCli((tx) => tx.addOutput({ ...cliOutput(), nativeScript: keyGuard }));
    const [, output] = bodyValue(payload, 1) as Array<Map<number, unknown>>;
    expect(toHex((output.get(3) as CborTag).value as Uint8Array)).toBe(
      toHex(encode([0, [6, [0, fromHex(key)]]]))
    );
  });
});

describe("direct deposits", () => {
  it("writes key 25 as cardano-cli does", () => {
    const payload = likeCli((tx) => {
      tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.a2), 1000000n);
      tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.cip19), 3n);
      tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.v4Script), 2000000n);
    });
    expect(bodyBytes(payload, 25)).toBe(bodyBytes(cli.directDeposits.cborHex, 25));
  });

  it("pays a deposit from the inputs, like a donation", () => {
    const tx = dijkstra();
    tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.a2), 7000000n);
    payment(tx);
    expect(tx.getAdditionalOutputAda()).toBe(7000000n);
    const { payload } = tx.buildTransaction();
    const outputs = bodyValue(payload, 1) as Array<Map<number, bigint | number>>;
    const produced = outputs.reduce((sum, o) => sum + BigInt(o.get(1) as number), 0n);
    expect(stub.UTXOs[0].amount).toBe(
      produced + BigInt(bodyValue(payload, 2) as number) + 7000000n
    );
  });

  it("rejects a second deposit to an account and a negative one", () => {
    const tx = dijkstra();
    tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.a2), 1n);
    expect(() => tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.a2), 1n)).toThrow(
      "is already added"
    );
    expect(() => tx.addDirectDeposit(rewardAccount(cli.stakeAddresses.cip19), -1n)).toThrow(
      "must not be negative"
    );
  });
});

describe("account balance intervals", () => {
  it("writes keys 26 and 27 as cardano-cli does: exact, lower, upper and both bounds", () => {
    const { a2, cip19, v4Script: script } = cli.stakeAddresses;
    const payload = likeCli((tx) => {
      tx.addAccountBalanceInterval(rewardAccount(script), { upperBound: 7n });
      tx.addAccountBalanceInterval(rewardAccount(a2), { exactValue: 1000000n });
      tx.addAccountBalanceInterval(rewardAccount(cip19), { lowerBound: 5n });
      tx.addStartingAccountBalanceInterval(rewardAccount(cip19), { exactValue: 0n });
      tx.addStartingAccountBalanceInterval(rewardAccount(a2), { lowerBound: 5n, upperBound: 7n });
    });
    expect(bodyBytes(payload, 26)).toBe(bodyBytes(cli.accountBalanceIntervals.cborHex, 26));
    expect(bodyBytes(payload, 27)).toBe(bodyBytes(cli.accountBalanceIntervals.cborHex, 27));
  });

  it("rejects an interval without a bound, with nothing in it, or negative", () => {
    const tx = dijkstra();
    const account = rewardAccount(cli.stakeAddresses.a2);
    expect(() => tx.addAccountBalanceInterval(account, {} as types.AccountBalanceInterval)).toThrow(
      "needs a lower bound, an upper bound or both"
    );
    expect(() => tx.addAccountBalanceInterval(account, { lowerBound: 7n, upperBound: 7n })).toThrow(
      "holds no balance"
    );
    expect(() => tx.addAccountBalanceInterval(account, { exactValue: -1n })).toThrow(
      "can't be negative"
    );
    // the upper bound is exclusive, so [_, 0) holds nothing
    expect(() => tx.addAccountBalanceInterval(account, { upperBound: 0n })).toThrow(
      "with upper bound 0 holds no balance"
    );
    tx.addStartingAccountBalanceInterval(account, { upperBound: 1n });
    tx.addAccountBalanceInterval(account, { exactValue: 0n });
    expect(() => tx.addAccountBalanceInterval(account, { exactValue: 1n })).toThrow(
      "is already added"
    );
  });
});

describe("sub-transactions", () => {
  const newSub = () => new SubTransaction({ protocolParams: params });
  const subInput = () => keyInput("ab", 0, 20000000n);

  it("writes a body without fee, with key 24 as cardano-cli does", () => {
    const sub = newSub();
    sub.addInput(subInput());
    sub.addOutput(cliOutput());
    sub.addRequiredTopLevelGuard(keyCred(cli.sigScriptKeyHash));
    sub.addRequiredTopLevelGuard(scenarios.scriptCred(cli.v4ScriptHash), 42);
    const { hash, payload } = sub.buildTransaction();
    const fromCli = cli.subTransaction.cborHex;
    expect(bodyKeys(payload)).toEqual([0, 1, 24]);
    expect(bodyBytes(payload, 24)).toBe(bodyBytes(fromCli, 24));
    expect(bodyValue(payload, 0)).toEqual(bodyValue(fromCli, 0));
    // the same output, in the map form where cardano-cli writes the array form
    const [output] = bodyValue(payload, 1) as Array<Map<number, unknown>>;
    const [cliOut] = bodyValue(fromCli, 1) as Array<Array<unknown>>;
    expect([output.get(0), output.get(1)]).toEqual(cliOut);
    expect(decode(fromHex(payload))).toHaveLength(3);
    expect(hash).toBe(toHex(blake2b256(tree(payload).at(0)!.bytes)));
  });

  it("carries a signed sub-transaction byte for byte, cardano-cli's set tags included", () => {
    const tx = dijkstra();
    tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] });
    tx.addGuard(keyCred(cli.sigScriptKeyHash));
    tx.addGuard(v4Cred(), cliRedeemer());
    withCollateral(tx);
    tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress });
    const { payload } = tx.buildTransaction();
    expect(bodyBytes(payload, 23)).toBe(`81${cli.subTransaction.cborHex}`);
    expect(tx.getSubTransactions()).toEqual([
      {
        hash: toHex(blake2b256(tree(cli.subTransaction.cborHex).at(0)!.bytes)),
        payload: cli.subTransaction.cborHex,
      },
    ]);
  });

  it("keeps a sub-transaction's non-canonical encoding as written", () => {
    // cardano-cli's sub-transaction with its empty witness set a0 rewritten by hand as b8 00, a
    // map whose length 0 takes a needless extra byte: a re-encoding would write a0 again
    const cliHex: string = cli.subTransaction.cborHex;
    expect(cliHex.endsWith("a0f6")).toBe(true);
    const written = `${cliHex.slice(0, -4)}b800f6`;
    const tx = dijkstra();
    tx.addSubTransaction(written, { inputs: [subInput()] });
    tx.addGuard(keyCred(cli.sigScriptKeyHash));
    tx.addGuard(v4Cred(), cliRedeemer());
    withCollateral(tx);
    tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress });
    expect(bodyBytes(tx.buildTransaction().payload, 23)).toBe(`81${written}`);
    // the id hashes the body only, so it is cardano-cli's
    expect(tx.getSubTransactions()[0].hash).toBe(toHex(blake2b256(tree(cliHex).at(0)!.bytes)));
  });

  it("balances the batch: the sub-transaction's inputs and outputs count", () => {
    const tx = dijkstra();
    tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] });
    tx.addGuard(keyCred(cli.sigScriptKeyHash));
    tx.addGuard(scenarios.scriptCred(cli.v4ScriptHash));
    payment(tx);
    const { payload } = tx.buildTransaction();
    const outputs = bodyValue(payload, 1) as Array<Map<number, number>>;
    const produced = outputs.reduce((sum, o) => sum + BigInt(o.get(1)!), 0n);
    // top-level input + 20 ada in the sub-transaction = top outputs + its 5 ada output + fee
    expect(stub.UTXOs[0].amount + 20000000n).toBe(
      produced + 5000000n + BigInt(bodyValue(payload, 2) as number)
    );
  });

  it("leaves a sub-transaction's inputs out of coin selection", () => {
    const build = (inputs: Array<Input>) => {
      const tx = dijkstra();
      tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] });
      tx.addGuard(keyCred(cli.sigScriptKeyHash));
      tx.addGuard(scenarios.scriptCred(cli.v4ScriptHash));
      tx.addOutput({ address: stub.receiverAddress, amount: 5000000n, tokens: [] });
      tx.prepareTransaction({ inputs, changeAddress: stub.changeAddress });
      expect(tx.spendsInput(subInput())).toBe(true);
      expect(tx.hasInput(subInput())).toBe(false);
      return tx.buildTransaction().payload;
    };
    // offered first, the sub-transaction's UTxO would be the top level's first input
    expect(build([subInput(), stub.UTXOs[0]])).toBe(build([stub.UTXOs[0]]));
  });

  it("spends an input once in the batch, in either order of adding", () => {
    const subId = toHex(blake2b256(tree(cli.subTransaction.cborHex).at(0)!.bytes));
    const subFirst = dijkstra();
    subFirst.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] });
    expect(() => subFirst.addInput(subInput())).toThrow(
      `is already spent by sub-transaction ${subId}`
    );
    const inputFirst = dijkstra();
    inputFirst.addInput(subInput());
    expect(() =>
      inputFirst.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] })
    ).toThrow("which the top-level transaction already spends");
    const built = (amount: bigint) => {
      const sub = newSub();
      sub.addInput(subInput());
      sub.addOutput({ ...cliOutput(), amount });
      return sub.buildTransaction();
    };
    const [first, second] = [built(5000000n), built(6000000n)];
    const twoSubs = dijkstra();
    twoSubs.addSubTransaction(first.payload, { inputs: [subInput()] });
    expect(() => twoSubs.addSubTransaction(second.payload, { inputs: [subInput()] })).toThrow(
      `which sub-transaction ${first.hash} already spends`
    );
  });

  it("counts the deposits and refunds a sub-transaction states", () => {
    const sub = newSub();
    sub.addInput(subInput());
    sub.addCertificate({
      type: CertificateType.STAKE_KEY_REGISTRATION,
      cert: { stakeCredential: scenarios.stakeCred, deposit: 2000000n },
    });
    sub.addCertificate({
      type: CertificateType.STAKE_KEY_DE_REGISTRATION,
      cert: { stakeCredential: scenarios.stakeCred2, deposit: 400000n },
    });
    sub.addDirectDeposit(rewardAccount(cli.stakeAddresses.a2), 1000000n);
    sub.addWithdrawal({ rewardAccount: scenarios.rewardAddress, amount: 30n });
    const tx = dijkstra();
    tx.addSubTransaction(sub.buildTransaction().payload, { inputs: [subInput()] });
    expect(tx.getAdditionalOutputAda()).toBe(3000000n);
    expect(tx.getAdditionalInputAda()).toBe(400030n);
    expect(tx.getInputAmount().ada).toBe(20000000n);
  });

  it("prices the sub-transactions' execution units with the top level's, rounded up once", () => {
    const sub = newSub();
    sub.addInput(subInput());
    sub.addMint({
      policyId: cli.v4ScriptHash,
      assets: [{ assetName: "01", amount: 1n }],
      plutusScript: v4Script,
      redeemer: { plutusData: 0, exUnits: { mem: 20, steps: 0 } },
    });
    sub.addOutput({
      ...cliOutput(),
      amount: 20000000n,
      tokens: [{ policyId: cli.v4ScriptHash, assetName: "01", amount: 1n }],
    });
    const tx = dijkstra();
    tx.addSubTransaction(sub.buildTransaction().payload, { inputs: [subInput()] });
    tx.addGuard(v4Cred(), { plutusData: 0, exUnits: { mem: 1, steps: 0 } });
    withCollateral(tx);
    payment(tx);
    // (20 + 1) * 0.0577 = 1.2117 rounds up to 2: rounding each would give 2 + 1, and leaving the
    // sub-transaction out would give 1
    expect(tx.calculateFee()).toBe(44n * BigInt(tx.calculateTxSize()) + 155381n + 2n);
  });

  it("collateralizes the batch when only a sub-transaction runs Plutus", () => {
    const sub = newSub();
    sub.addInput(subInput());
    sub.addMint({
      policyId: cli.v4ScriptHash,
      assets: [{ assetName: "01", amount: 1n }],
      plutusScript: v4Script,
      redeemer: { plutusData: 0, exUnits: { mem: 1000000, steps: 500000000 } },
    });
    sub.addOutput({
      ...cliOutput(),
      amount: 20000000n,
      tokens: [{ policyId: cli.v4ScriptHash, assetName: "01", amount: 1n }],
    });
    const tx = dijkstra();
    tx.addSubTransaction(sub.buildTransaction().payload, { inputs: [subInput()] });
    expect(tx.isPlutusTransaction()).toBe(false);
    expect(tx.needsCollateral()).toBe(true);
    tx.addOutput({ address: stub.receiverAddress, amount: 5000000n, tokens: [] });
    expect(() =>
      tx.prepareTransaction({ inputs: [stub.UTXOs[0]], changeAddress: stub.changeAddress })
    ).toThrow("Not enough collateral supplied");
    tx.prepareTransaction({
      inputs: [stub.UTXOs[0]],
      changeAddress: stub.changeAddress,
      collateralInputs: [keyInput("cd", 0, 5000000n)],
    });
    const { payload } = tx.buildTransaction();
    expect(bodyKeys(payload)).toEqual(expect.arrayContaining([13, 17, 23]));
    // its own body runs no script, so it has no script data hash
    expect(bodyKeys(payload)).not.toContain(11);
    // ⌈1000000 * 0.0577 + 500000000 * 0.0000721⌉ = 57700 + 36050
    expect(tx.calculateFee()).toBe(44n * BigInt(tx.calculateTxSize()) + 155381n + 93750n);
  });

  it("prices reference scripts over the batch", () => {
    // a 20000 byte script read by the top level and a 10000 byte one read by the sub-transaction
    const bigScript = (size: number, fill: number): PlutusScript => ({
      cborHex: toHex(encode(new Uint8Array(size).fill(fill))),
      type: PlutusScriptType.PlutusScriptV3,
    });
    const top = bigScript(20000 - 3, 1); // 3 bytes of byte string header
    const inSub = bigScript(10000 - 3, 2);
    const sub = newSub();
    sub.addInput(subInput());
    sub.addReferenceInput({ txId: "ee".repeat(32), index: 0 });
    sub.addOutput({ ...cliOutput(), amount: 20000000n });
    const tx = dijkstra();
    tx.addSubTransaction(sub.buildTransaction().payload, {
      inputs: [subInput()],
      referenceInputs: [{ txId: "ee".repeat(32), index: 0, plutusScript: inSub }],
    });
    tx.addReferenceInput({ txId: "ef".repeat(32), index: 0, plutusScript: top });
    payment(tx);
    // 30000 bytes: 25600 at 15 and 4400 at 18 = 384000 + 79200, where pricing each would be 450000
    expect(tx.calculateFee()).toBe(44n * BigInt(tx.calculateTxSize()) + 155381n + 463200n);
  });

  it("checks a sub-transaction's required top-level guards", () => {
    const tx = dijkstra();
    tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] });
    tx.addGuard(keyCred(cli.sigScriptKeyHash));
    expect(() => payment(tx)).toThrow(`requires the guard ${cli.v4ScriptHash}`);
  });

  it("checks the top level's own required top-level guards against its guards", () => {
    const tx = dijkstra();
    tx.addRequiredTopLevelGuard(keyCred("ff".repeat(28)));
    expect(() => payment(tx)).toThrow(
      `The transaction requires the top-level guard ${"ff".repeat(28)}, which it lacks`
    );
    tx.addGuard(keyCred("ff".repeat(28)));
    expect(bodyKeys(tx.buildTransaction().payload)).toEqual(expect.arrayContaining([14, 24]));
  });

  it("takes a datum for a Plutus required top-level guard only", () => {
    const sub = newSub();
    expect(() => sub.addRequiredTopLevelGuard(keyCred("ff".repeat(28)), 42)).toThrow(
      "runs no Plutus script, so takes no datum"
    );
    expect(() => sub.addRequiredTopLevelGuard(sigCred(), 42)).toThrow("takes no datum");
    expect(() => sub.addRequiredTopLevelGuard(v4Cred())).toThrow(
      "is a Plutus script and needs a datum"
    );
    sub.addRequiredTopLevelGuard(v4Cred(), 42);
    sub.addRequiredTopLevelGuard(sigCred());
    // a bare script hash may be either, so it is taken with or without a datum
    newSub().addRequiredTopLevelGuard(scenarios.scriptCred(cli.v4ScriptHash));
    expect(sub.getRequiredTopLevelGuards()).toHaveLength(2);
  });

  it("must spend an input, built here or carried", () => {
    const sub = newSub();
    sub.addOutput(cliOutput());
    expect(() => sub.buildTransaction()).toThrow("A sub-transaction must spend at least one input");
    // [ {0: [], 1: []}, {}, nil ]
    expect(() => dijkstra().addSubTransaction("83a200800180a0f6", { inputs: [] })).toThrow(
      "Invalid sub-transaction: it spends no input"
    );
  });

  it("rejects bytes that aren't a sub-transaction, and unresolved inputs", () => {
    const tx = dijkstra();
    expect(() => tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [] })).toThrow(
      `The input ${"ab".repeat(32)}#0 of the sub-transaction is not in utxos`
    );
    // [ {0: [], 1: [], 2: 0}, {}, nil ]: a fee, which a sub-transaction body can't hold
    expect(() => tx.addSubTransaction("83a3008001800200a0f6", { inputs: [] })).toThrow(
      "body key 2 is not allowed in a sub-transaction"
    );
    expect(() => tx.addSubTransaction("ff", { inputs: [] })).toThrow("Invalid sub-transaction");
    // [ {0: [], 1: []}, {}, true, nil ]: the 4-element form is a top-level transaction's
    expect(() => tx.addSubTransaction("84a200800180a0f5f6", { inputs: [] })).toThrow(
      "expected [body, witness_set, auxiliary_data / nil]"
    );
    tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] });
    expect(() =>
      tx.addSubTransaction(cli.subTransaction.cborHex, { inputs: [subInput()] })
    ).toThrow("is already added");
  });

  it("has no fee, collateral, balance, nesting or Plutus V1 to V3 of its own", () => {
    const sub = newSub();
    expect(sub.era).toBe("dijkstra");
    expect(() => sub.calculateFee()).toThrow("A sub-transaction has no fee");
    expect(() => sub.setFee()).toThrow("A sub-transaction has no fee");
    expect(() => sub.addCollateral(keyInput("cd", 0, 1n))).toThrow("has no collateral");
    expect(() => sub.setTotalCollateral(1n)).toThrow("has no total collateral");
    expect(() => sub.prepareTransaction({ inputs: [], changeAddress: stub.changeAddress })).toThrow(
      "has no balance of its own"
    );
    expect(() => sub.addSubTransaction()).toThrow("has no sub-transactions of its own");
    expect(() => sub.addStartingAccountBalanceInterval()).toThrow(
      "has no starting account balance intervals"
    );
    expect(() =>
      sub.addMint({
        policyId: toHex(getPlutusScriptHash(stub.plutusScriptV3S1)),
        assets: [{ assetName: "01", amount: 1n }],
        plutusScript: stub.plutusScriptV3S1,
        redeemer: cliRedeemer(),
      })
    ).toThrow("can't run in a sub-transaction");
  });
});

describe("Plutus V1 to V3 in a top-level transaction", () => {
  const v3Hash = toHex(getPlutusScriptHash(stub.plutusScriptV3S1));
  const v3Mint = () => ({
    policyId: v3Hash,
    assets: [{ assetName: "01", amount: 1n }],
    plutusScript: stub.plutusScriptV3S1,
    redeemer: scenarios.redeemer,
  });
  const v3Tx = () => {
    const tx = dijkstra();
    tx.addMint(v3Mint());
    tx.addOutput({
      ...cliOutput(),
      tokens: [{ policyId: v3Hash, assetName: "01", amount: 1n }],
    });
    return tx;
  };
  const prepare = (tx: Transaction) =>
    tx.prepareTransaction({
      inputs: [stub.UTXOs[0]],
      changeAddress: stub.changeAddress,
      collateralInputs: [keyInput("cd", 0, 5000000n)],
    });
  const legacy = "A transaction that runs Plutus V1 to V3";

  it("builds with key guards and a balanced sub-transaction", () => {
    const sub = newSubBalanced();
    const tx = v3Tx();
    tx.addGuard(keyCred("ff".repeat(28)));
    tx.addSubTransaction(sub, { inputs: [keyInput("ab", 0, 5000000n)] });
    prepare(tx);
    expect(bodyKeys(tx.buildTransaction().payload)).toEqual(expect.arrayContaining([14, 23]));
  });

  it("rejects a script guard", () => {
    const tx = v3Tx();
    tx.addGuard(sigCred());
    expect(() => prepare(tx)).toThrow(`${legacy} can't have a script guard`);
  });

  it("rejects a sub-transaction that adds to its balance", () => {
    const tx = v3Tx();
    tx.addSubTransaction(newSubBalanced(), { inputs: [keyInput("ab", 0, 6000000n)] });
    expect(() => prepare(tx)).toThrow(`${legacy} must balance on its own`);
  });

  it("builds when its sub-transactions add nothing together, one taking what another adds", () => {
    // ab..#0 holds 6 ada for a 5 ada output (+1), ac..#0 holds 4 ada for a 5 ada output (-1)
    const tx = v3Tx();
    tx.addSubTransaction(newSubBalanced(), { inputs: [keyInput("ab", 0, 6000000n)] });
    tx.addSubTransaction(newSubBalanced("ac"), { inputs: [keyInput("ac", 0, 4000000n)] });
    prepare(tx);
    expect(bodyKeys(tx.buildTransaction().payload)).toContain(23);
    // one ada more and the pair adds to the balance
    const unbalanced = v3Tx();
    unbalanced.addSubTransaction(newSubBalanced(), { inputs: [keyInput("ab", 0, 6000000n)] });
    unbalanced.addSubTransaction(newSubBalanced("ac"), { inputs: [keyInput("ac", 0, 5000000n)] });
    expect(() => prepare(unbalanced)).toThrow(`${legacy} must balance on its own`);
  });

  it("counts a sub-transaction's burn against the tokens it spends", () => {
    // the sub-transaction spends 5 ada and one V4 token, burns the token and pays 5 ada
    const token = { policyId: cli.v4ScriptHash, assetName: "01", amount: 1n };
    const holding = keyInput("ab", 0, 5000000n, { tokens: [token] });
    const sub = new SubTransaction({ protocolParams: params });
    sub.addInput(holding);
    sub.addMint({
      policyId: cli.v4ScriptHash,
      assets: [{ assetName: "01", amount: -1n }],
      plutusScript: v4Script,
      redeemer: cliRedeemer(),
    });
    sub.addOutput(cliOutput());
    const tx = v3Tx();
    tx.addSubTransaction(sub.buildTransaction().payload, { inputs: [holding] });
    prepare(tx);
    expect(tx.getOutputAmount().tokens).toEqual(expect.arrayContaining([{ ...token, amount: 1n }]));
    expect(bodyKeys(tx.buildTransaction().payload)).toContain(23);
  });

  it("rejects direct deposits, account balance intervals and required top-level guards", () => {
    const account = rewardAccount(cli.stakeAddresses.a2);
    const deposit = v3Tx();
    deposit.addDirectDeposit(account, 1n);
    expect(() => prepare(deposit)).toThrow(`${legacy} can't have a direct deposit`);
    const interval = v3Tx();
    interval.addAccountBalanceInterval(account, { exactValue: 0n });
    expect(() => prepare(interval)).toThrow(`${legacy} can't have an account balance interval`);
    const required = v3Tx();
    required.addRequiredTopLevelGuard(keyCred("ff".repeat(28)));
    expect(() => prepare(required)).toThrow(`${legacy} can't have a required top-level guard`);
  });

  it("leaves a V4 transaction free to have a script guard", () => {
    const tx = dijkstra();
    tx.addGuard(v4Cred(), cliRedeemer());
    tx.addGuard(sigCred());
    tx.addOutput(cliOutput());
    prepare(tx);
    expect(witnessValue(tx.buildTransaction().payload, 5)).toEqual(
      new Map([
        [
          [6, 0],
          [0, [200, 100]],
        ],
      ])
    );
  });

  // a sub-transaction spending 5 ada (ab..#0, or another byte's #0) into an output of 5 ada
  function newSubBalanced(txIdByte = "ab") {
    const sub = new SubTransaction({ protocolParams: params });
    sub.addInput(keyInput(txIdByte, 0, 5000000n));
    sub.addOutput(cliOutput());
    return sub.buildTransaction().payload;
  }
});

describe("protocol parameters 34 to 56", () => {
  it("encodes the Dijkstra keys as the CDDL types them", () => {
    const encoded = encodeProtocolParamUpdate({
      costMdls: { plutusV4: [1, 2] },
      maxRefScriptSizePerBlock: 1048576,
      maxRefScriptSizePerTx: 204800,
      refScriptCostStride: 25600,
      refScriptCostMultiplier: 1.2,
      maxPledgeLeverage: null,
      minPoolMargin: 0.015,
      leiosAnnouncementPeriodLength: 1000,
      leiosVotePeriodLength: 4000,
      leiosDiffusionPeriodLength: 7000,
      leiosCommitteeSize: 900,
      leiosQuorumStakeThreshold: 0.75,
      maxEndorserBlockReferencesSize: 40000,
      maxEndorserBlockTxsSize: 260000,
      maxEndorserBlockExecutionUnits: { mem: 70000000, steps: 50000000000 },
      maxRefScriptSizePerEndorserBlock: 1048576,
      perasMinCandidateBlockAge: 90,
      perasHealingFactor: 0.5,
      perasCertBoost: 15,
      perasTargetCommitteeSize: 800,
      perasBootstrapRound: null,
      perasQuorumThresholdSafetyMargin: 0.05,
      refInputsCostPerMultiAssetByte: 7n,
      refInputsCostPerDatumByte: 9n,
    });
    // built by hand: unit and positive intervals are tag 30 pairs in lowest terms,
    // 38 and 53 nil, 47 ex_units [mem, steps], cost model key 3
    const tag30 = (n: number, d: number) => new CborTag([n, d], 30);
    const expected = new Map<number, unknown>([
      [18, new Map([[3, [1, 2]]])],
      [34, 1048576],
      [35, 204800],
      [36, 25600],
      [37, tag30(6, 5)],
      [38, null],
      [39, tag30(3, 200)],
      [40, 1000],
      [41, 4000],
      [42, 7000],
      [43, 900],
      [44, tag30(3, 4)],
      [45, 40000],
      [46, 260000],
      [47, [70000000, 50000000000]],
      [48, 1048576],
      [49, 90],
      [50, tag30(1, 2)],
      [51, 15],
      [52, 800],
      [53, null],
      [54, tag30(1, 20)],
      [55, 7],
      [56, 9],
    ]);
    expect(toHex(encode(encoded))).toBe(toHex(encode(expected)));
  });

  it("accepts parameters 55 and 56 without changing the fee: the ledger has no term for them", () => {
    const referenceInput = {
      txId: "ee".repeat(32),
      index: 0,
      tokens: [{ policyId: "aa".repeat(28), assetName: "01", amount: 1n }],
      plutusData: 42,
    };
    const fee = (extra: Partial<ProtocolParams>) => {
      const tx = new Transaction({ protocolParams: { ...params, ...extra }, era: "dijkstra" });
      tx.addReferenceInput(referenceInput);
      tx.addOutput(cliOutput());
      tx.addInput(keyInput("ab", 0, 10000000n));
      tx.setFee(200000n);
      return tx.calculateFee();
    };
    const base = fee({});
    expect(fee({ refInputsCostPerMultiAssetByte: 0n, refInputsCostPerDatumByte: 0n })).toBe(base);
    expect(fee({ refInputsCostPerMultiAssetByte: 10n, refInputsCostPerDatumByte: 1000n })).toBe(
      base
    );
  });
});
