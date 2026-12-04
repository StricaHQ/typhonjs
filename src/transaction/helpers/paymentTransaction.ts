import Transaction from "../Transaction";
import type {
  CardanoAddress,
  Output,
  Input,
  ProtocolParams,
  AuxiliaryData,
  Era,
} from "../../types";

export const paymentTransaction = ({
  inputs,
  outputs,
  changeAddress,
  auxiliaryData,
  ttl,
  protocolParams,
  era,
}: {
  inputs: Array<Input>;
  outputs: Array<Output>;
  changeAddress: CardanoAddress;
  auxiliaryData?: AuxiliaryData;
  ttl: number;
  protocolParams: ProtocolParams;
  era?: Era;
}): Transaction => {
  const transaction = new Transaction({ protocolParams, era });

  // Add Outputs
  outputs.forEach((output) => {
    transaction.addOutput(output);
  });

  transaction.setTTL(ttl);

  if (auxiliaryData) {
    transaction.setAuxiliaryData(auxiliaryData);
  }

  return transaction.prepareTransaction({ inputs, changeAddress });
};

export default paymentTransaction;
