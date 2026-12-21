// Same-address Vector migrate confirmation facts. Pure: no RPC and no signing.
import { localPacketPreview, type SignPreviewJson } from "./solana-preview.js";

export interface VectorMigrateGuarantee {
  addressBefore: string;
  addressAfter: string;
  systemAddressBefore: string;
  systemAddressAfter: string;
  verifierBefore: "Ed25519";
  verifierAfter: "ML-DSA-44";
  sameAddress: true;
  sameSystemAddress: true;
}

export interface VectorMigrateReview extends VectorMigrateGuarantee {
  preview: SignPreviewJson;
}

export function vectorMigrateGuarantee(address: string, systemAddress: string): VectorMigrateGuarantee {
  return {
    addressBefore: address,
    addressAfter: address,
    systemAddressBefore: systemAddress,
    systemAddressAfter: systemAddress,
    verifierBefore: "Ed25519",
    verifierAfter: "ML-DSA-44",
    sameAddress: true,
    sameSystemAddress: true,
  };
}

/** Confirmation picture for one compiled migrate packet. */
export function vectorMigrateReview(bytes: Uint8Array, address: string, systemAddress: string, feePayer: string): VectorMigrateReview {
  return {
    ...vectorMigrateGuarantee(address, systemAddress),
    preview: localPacketPreview(bytes, feePayer),
  };
}
