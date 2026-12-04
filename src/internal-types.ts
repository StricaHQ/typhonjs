import type { CborTag, EncodedCbor, IndefiniteArray } from "@stricahq/cbors";
import type { CertificateType, HashType, VoterType, VoteType, WitnessType } from "./types";

export type TokenBundle = Record<
  string, // this is policy id
  Array<{
    assetName: string;
    amount: bigint;
  }>
>;

export enum TransactionBodyItemType {
  INPUTS = 0,
  OUTPUTS = 1,
  FEE = 2,
  TTL = 3,
  CERTIFICATES = 4,
  WITHDRAWALS = 5,
  AUXILIARY_DATA_HASH = 7,
  VALIDITY_INTERVAL_START = 8,
  MINT = 9,
  SCRIPT_DATA_HASH = 11,
  COLLATERAL_INPUTS = 13,
  REQUIRED_SIGNERS = 14,
  NETWORK_ID = 15,
  COLLATERAL_OUTPUT = 16,
  TOTAL_COLLATERAL = 17,
  REFERENCE_INPUTS = 18,
  VOTING_PROCEDURES = 19,
  PROPOSAL_PROCEDURES = 20,
  TREASURY_AMOUNT = 21,
  DONATION_AMOUNT = 22,
  // Dijkstra era; key 14 holds guards there, of which required signers are the key hashes
  SUB_TRANSACTIONS = 23,
  REQUIRED_TOP_LEVEL_GUARDS = 24,
  DIRECT_DEPOSITS = 25,
  ACCOUNT_BALANCE_INTERVALS = 26,
  STARTING_ACCOUNT_BALANCE_INTERVALS = 27,
}

export enum OutputItemType {
  ADDRESS = 0,
  VALUE = 1,
  DATUM_OPTION = 2,
  SCRIPT_REF = 3,
}

export type EncodedInput = [Uint8Array, number]; // number is trx index
export type EncodedCollateralInput = [Uint8Array, number]; // number is trx index
export type EncodedTokens = Map<Uint8Array, Map<Uint8Array, bigint>>;
export type EncodedAmount = bigint | [bigint, EncodedTokens];
export type EncodedDatumOption = [0, Uint8Array] | [1, CborTag];
export type EncodedOutput = Map<
  OutputItemType,
  Uint8Array | EncodedAmount | EncodedDatumOption | CborTag
>;
export type EncodedWithdrawals = Map<Uint8Array, bigint>;
export type EncodedCredential = [HashType, Uint8Array];
export type EncodedCommitteeHotCredential = EncodedCredential;
export type EncodedCommitteeColdCredential = EncodedCredential;
export type EncodedDRepCredential = EncodedCredential;
export type EncodedDRep = [0, Uint8Array] | [1, Uint8Array] | [2] | [3];
export type EncodedAnchor = [string, Uint8Array] | null;
export type EncodedStakeRegistrationCertificate = [
  CertificateType.STAKE_REGISTRATION,
  EncodedCredential,
];
export type EncodedStakeDeRegistrationCertificate = [
  CertificateType.STAKE_DE_REGISTRATION,
  EncodedCredential,
];
export type EncodedStakeDelegationCertificate = [
  CertificateType.STAKE_DELEGATION,
  EncodedCredential,
  Uint8Array,
];
export type EncodedStakeKeyRegistrationCertificate = [
  CertificateType.STAKE_KEY_REGISTRATION,
  EncodedCredential,
  bigint,
];
export type EncodedStakeKeyDeRegistrationCertificate = [
  CertificateType.STAKE_KEY_DE_REGISTRATION,
  EncodedCredential,
  bigint,
];
export type EncodedVoteDelegationCertificate = [
  CertificateType.VOTE_DELEGATION,
  EncodedCredential,
  EncodedDRep,
];
export type EncodedStakeVoteDelegationCertificate = [
  CertificateType.STAKE_VOTE_DELEG,
  EncodedCredential,
  Uint8Array,
  EncodedDRep,
];
export type EncodedStakeRegDelegationCertificate = [
  CertificateType.STAKE_REG_DELEG,
  EncodedCredential,
  Uint8Array,
  bigint,
];
export type EncodedVoteRegDelegationCertificate = [
  CertificateType.VOTE_REG_DELEG,
  EncodedCredential,
  EncodedDRep,
  bigint,
];
export type EncodedStakeVoteRegDelegationCertificate = [
  CertificateType.STAKE_VOTE_REG_DELEG,
  EncodedCredential,
  Uint8Array,
  EncodedDRep,
  bigint,
];
export type EncodedCommitteeAuthHotCertificate = [
  CertificateType.COMMITTEE_AUTH_HOT,
  EncodedCommitteeColdCredential,
  EncodedCommitteeHotCredential,
];
export type EncodedCommitteeResignColdCertificate = [
  CertificateType.COMMITTEE_RESIGN_COLD,
  EncodedCommitteeColdCredential,
  EncodedAnchor,
];
export type EncodedDRepRegCertificate = [
  CertificateType.DREP_REG,
  EncodedDRepCredential,
  bigint,
  EncodedAnchor,
];
export type EncodedDRepDeRegCertificate = [
  CertificateType.DREP_DE_REG,
  EncodedDRepCredential,
  bigint,
];
export type EncodedDRepUpdateCertificate = [
  CertificateType.DREP_UPDATE,
  EncodedDRepCredential,
  EncodedAnchor,
];
export type EncodedCertificate =
  | EncodedStakeRegistrationCertificate
  | EncodedStakeDeRegistrationCertificate
  | EncodedStakeDelegationCertificate
  | EncodedStakeKeyRegistrationCertificate
  | EncodedStakeKeyDeRegistrationCertificate
  | EncodedVoteDelegationCertificate
  | EncodedStakeVoteDelegationCertificate
  | EncodedStakeRegDelegationCertificate
  | EncodedVoteRegDelegationCertificate
  | EncodedStakeVoteRegDelegationCertificate
  | EncodedCommitteeAuthHotCertificate
  | EncodedCommitteeResignColdCertificate
  | EncodedDRepRegCertificate
  | EncodedDRepDeRegCertificate
  | EncodedDRepUpdateCertificate;

export type EncodedExUnits = [number, number];
export type EncodedVKeyWitness = [Uint8Array, Uint8Array];
export type EncodedPlutusScript = Uint8Array;
export type EncodedPlutusData =
  | number
  | bigint
  | Uint8Array
  | Array<EncodedPlutusData>
  | IndefiniteArray
  | Map<EncodedPlutusData, EncodedPlutusData>
  | CborTag
  | EncodedCbor;

// a map from [tag, index] to [data, ex_units]: the list form is rejected from protocol version 12
export type EncodedRedeemers = Map<[number, number], [EncodedPlutusData, EncodedExUnits]>;

export type EncodedWitnesses = Map<WitnessType.V_KEY_WITNESS, Array<EncodedVKeyWitness>> &
  Map<WitnessType.NATIVE_SCRIPT, Array<EncodedNativeScript>> &
  Map<WitnessType.PLUTUS_SCRIPT_V1, Array<EncodedPlutusScript>> &
  Map<WitnessType.PLUTUS_SCRIPT_V2, Array<EncodedPlutusScript>> &
  Map<WitnessType.PLUTUS_SCRIPT_V3, Array<EncodedPlutusScript>> &
  Map<WitnessType.PLUTUS_SCRIPT_V4, Array<EncodedPlutusScript>> &
  Map<WitnessType.PLUTUS_DATA, Array<EncodedPlutusData>> &
  Map<WitnessType.REDEEMER, EncodedRedeemers>;

// NativeScript types
type NativeScriptPubKeyHash = [0, Uint8Array];
type NativeScriptAll = [1, Array<EncodedNativeScript>];
type NativeScriptAny = [2, Array<EncodedNativeScript>];
type NativeScriptNOfK = [3, number, Array<EncodedNativeScript>];
type NativeScriptInvalidBefore = [4, number];
type NativeScriptInvalidAfter = [5, number];
type NativeScriptGuard = [6, EncodedCredential];

export type EncodedNativeScript =
  | NativeScriptPubKeyHash
  | NativeScriptAll
  | NativeScriptAny
  | NativeScriptNOfK
  | NativeScriptInvalidBefore
  | NativeScriptInvalidAfter
  | NativeScriptGuard;
// NativeScript types end

export type EncodedConstitution = [EncodedAnchor, Uint8Array | null];

// key 14 in Dijkstra: plain key hashes, or credentials once a guard is a script
export type EncodedGuards = Array<Uint8Array> | Array<EncodedCredential>;
// an exact balance, or [inclusive lower, exclusive upper] with nil for an open end
export type EncodedAccountBalanceInterval = bigint | [bigint | null, bigint | null];

// Voting Procedure encoding types
export type EncodedGovActionId = [Uint8Array, number];
export type EncodedVote = VoteType;
export type EncodedVoter = [VoterType, Uint8Array];
export type EncodedVotingProcedure = [EncodedVote, EncodedAnchor];
export type EncodedVotingProcedures = Map<
  EncodedVoter,
  Map<EncodedGovActionId, EncodedVotingProcedure>
>;

// Proposal Procedure encoding types
export type EncodedProtocolParamUpdate = Map<number, unknown>;
export type EncodedProtocolVersion = [number, number];
export type EncodedParamChangeAction = [
  0,
  EncodedGovActionId | null,
  EncodedProtocolParamUpdate,
  Uint8Array | null,
];

export type EncodedHFInitAction = [1, EncodedGovActionId | null, EncodedProtocolVersion];
export type EncodedTreasuryWithdrawalsAction = [2, Map<Uint8Array, bigint>, Uint8Array | null];
export type EncodedNoConfidenceAction = [3, EncodedGovActionId | null];
export type EncodedUpdateCommittee = [
  4,
  EncodedGovActionId | null,
  Array<EncodedCommitteeColdCredential>,
  Map<EncodedCommitteeColdCredential, number>,
  CborTag,
];
export type EncodedNewConstitution = [5, EncodedGovActionId | null, EncodedConstitution];
export type EncodedInfoAction = [6];
export type EncodedGovAction =
  | EncodedParamChangeAction
  | EncodedHFInitAction
  | EncodedTreasuryWithdrawalsAction
  | EncodedNoConfidenceAction
  | EncodedUpdateCommittee
  | EncodedNewConstitution
  | EncodedInfoAction;
export type EncodedProposalProcedure = [bigint, Uint8Array, EncodedGovAction, EncodedAnchor];
