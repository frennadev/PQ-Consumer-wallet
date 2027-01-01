/-!
# Aetherbase transaction decoder — Lean 4 core model

Models the exact-width fragment of
`packages/extension/src/shared/solana-decode.ts` for:

* System Program SOL transfers (opcode 2, exactly 12 bytes)
* SPL Token transfers (opcode 3, exactly 9 bytes)
* SPL Token checked transfers (opcode 12, exactly 10 bytes)

See `README.md` for what is and is not claimed.
-/

namespace TxDecoder

def readU32 (data : ByteArray) (offset : Nat) : Option UInt32 :=
  if offset + 4 ≤ data.size then
    some <|
      (data.get! offset).toUInt32
      ||| ((data.get! (offset + 1)).toUInt32 <<< 8)
      ||| ((data.get! (offset + 2)).toUInt32 <<< 16)
      ||| ((data.get! (offset + 3)).toUInt32 <<< 24)
  else
    none

def readU64 (data : ByteArray) (offset : Nat) : Option UInt64 :=
  if offset + 8 ≤ data.size then
    let b (i : Nat) := (data.get! (offset + i)).toUInt64
    some <|
      b 0 ||| (b 1 <<< 8) ||| (b 2 <<< 16) ||| (b 3 <<< 24)
      ||| (b 4 <<< 32) ||| (b 5 <<< 40) ||| (b 6 <<< 48) ||| (b 7 <<< 56)
  else
    none

/-- Mirrors TypeScript `partial` / `trailing` / `unknown` (`partial` is a Lean keyword). -/
inductive DecodeError where
  | truncated
  | leftover
  | unrecognized
  deriving DecidableEq, Repr

inductive SystemDecoded where
  | transfer (lamports : UInt64)
  deriving DecidableEq, Repr

inductive TokenDecoded where
  | transfer (amount : UInt64)
  | transferChecked (amount : UInt64) (decimals : UInt8)
  deriving DecidableEq, Repr

inductive DecodeResult (α : Type) where
  | ok (value : α)
  | err (error : DecodeError)
  deriving DecidableEq, Repr

/-- Exact-width gate: accept only when every byte is consumed once. -/
def exactWidth (size need : Nat) : DecodeResult Unit :=
  if size < need then DecodeResult.err DecodeError.truncated
  else if size > need then DecodeResult.err DecodeError.leftover
  else DecodeResult.ok ()

theorem exactWidth_ok_iff (size need : Nat) :
    exactWidth size need = DecodeResult.ok () ↔ size = need := by
  constructor
  · intro h
    by_cases h₁ : size < need
    · simp [exactWidth, h₁] at h
    · by_cases h₂ : size > need
      · simp [exactWidth, h₁, h₂] at h
      · exact Nat.le_antisymm (Nat.le_of_not_gt h₂) (Nat.ge_of_not_lt h₁)
  · intro h
    simp [exactWidth, h]

theorem exactWidth_error_of_ne (size need : Nat) (hne : size ≠ need) :
    exactWidth size need = DecodeResult.err DecodeError.truncated
    ∨ exactWidth size need = DecodeResult.err DecodeError.leftover := by
  by_cases h₁ : size < need
  · left; simp [exactWidth, h₁]
  · right
    have h₂ : size > need := Nat.lt_of_le_of_ne (Nat.ge_of_not_lt h₁) (Ne.symm hne)
    simp [exactWidth, h₁, h₂]

/-- System Program SOL transfer, exact 12-byte layout. -/
def decodeSystem (data : ByteArray) : DecodeResult SystemDecoded :=
  match readU32 data 0 with
  | none => DecodeResult.err DecodeError.truncated
  | some op =>
    if op = 2 then
      if data.size < 12 then
        DecodeResult.err DecodeError.truncated
      else if data.size > 12 then
        DecodeResult.err DecodeError.leftover
      else
        match readU64 data 4 with
        | none => DecodeResult.err DecodeError.truncated
        | some lamports => DecodeResult.ok (SystemDecoded.transfer lamports)
    else
      DecodeResult.err DecodeError.unrecognized

/-- SPL Token transfer (9 bytes) / transfer-checked (10 bytes). -/
def decodeToken (data : ByteArray) : DecodeResult TokenDecoded :=
  if data.size = 0 then
    DecodeResult.err DecodeError.truncated
  else
    let op := data.get! 0
    if op = 3 then
      if data.size < 9 then DecodeResult.err DecodeError.truncated
      else if data.size > 9 then DecodeResult.err DecodeError.leftover
      else
        match readU64 data 1 with
        | none => DecodeResult.err DecodeError.truncated
        | some amount => DecodeResult.ok (TokenDecoded.transfer amount)
    else if op = 12 then
      if data.size < 10 then DecodeResult.err DecodeError.truncated
      else if data.size > 10 then DecodeResult.err DecodeError.leftover
      else
        match readU64 data 1 with
        | none => DecodeResult.err DecodeError.truncated
        | some amount => DecodeResult.ok (TokenDecoded.transferChecked amount (data.get! 9))
    else
      DecodeResult.err DecodeError.unrecognized

theorem decodeSystem_deterministic (data : ByteArray) :
    decodeSystem data = decodeSystem data := rfl

theorem decodeToken_deterministic (data : ByteArray) :
    decodeToken data = decodeToken data := rfl

/-- Successful System transfer ⇒ size = 12. -/
theorem decodeSystem_transfer_exact
    (data : ByteArray) (lamports : UInt64)
    (h : decodeSystem data = DecodeResult.ok (SystemDecoded.transfer lamports)) :
    data.size = 12 := by
  cases hOp : readU32 data 0 with
  | none => simp [decodeSystem, hOp] at h
  | some op =>
    by_cases hop : op = 2
    · simp [decodeSystem, hOp, hop] at h
      by_cases h₁ : data.size < 12
      · simp [h₁] at h
      · by_cases h₂ : data.size > 12
        · simp [h₁, h₂] at h
        · exact Nat.le_antisymm (Nat.le_of_not_gt h₂) (Nat.ge_of_not_lt h₁)
    · simp [decodeSystem, hOp, hop] at h

/-- Successful SPL transfer ⇒ size = 9. -/
theorem decodeToken_transfer_exact
    (data : ByteArray) (amount : UInt64)
    (h : decodeToken data = DecodeResult.ok (TokenDecoded.transfer amount)) :
    data.size = 9 := by
  by_cases hz : data.size = 0
  · simp [decodeToken, hz] at h
  · simp [decodeToken, hz] at h
    by_cases h3 : data.get! 0 = 3
    · simp [h3] at h
      by_cases h₁ : data.size < 9
      · simp [h₁] at h
      · by_cases h₂ : data.size > 9
        · simp [h₁, h₂] at h
        · exact Nat.le_antisymm (Nat.le_of_not_gt h₂) (Nat.ge_of_not_lt h₁)
    · by_cases h12 : data.get! 0 = 12
      · simp [h3, h12] at h
        by_cases h₁ : data.size < 10
        · simp [h₁] at h
        · by_cases h₂ : data.size > 10
          · simp [h₁, h₂] at h
          · cases hr : readU64 data 1 with
            | none => simp [h₁, h₂, hr] at h
            | some v => simp [h₁, h₂, hr] at h
      · simp [h3, h12] at h

/-- Successful checked transfer ⇒ size = 10. -/
theorem decodeToken_transferChecked_exact
    (data : ByteArray) (amount : UInt64) (decimals : UInt8)
    (h : decodeToken data = DecodeResult.ok (TokenDecoded.transferChecked amount decimals)) :
    data.size = 10 := by
  by_cases hz : data.size = 0
  · simp [decodeToken, hz] at h
  · simp [decodeToken, hz] at h
    by_cases h3 : data.get! 0 = 3
    · simp [h3] at h
      by_cases h₁ : data.size < 9
      · simp [h₁] at h
      · by_cases h₂ : data.size > 9
        · simp [h₁, h₂] at h
        · cases hr : readU64 data 1 with
          | none => simp [h₁, h₂, hr] at h
          | some v => simp [h₁, h₂, hr] at h
    · by_cases h12 : data.get! 0 = 12
      · simp [h3, h12] at h
        by_cases h₁ : data.size < 10
        · simp [h₁] at h
        · by_cases h₂ : data.size > 10
          · simp [h₁, h₂] at h
          · exact Nat.le_antisymm (Nat.le_of_not_gt h₂) (Nat.ge_of_not_lt h₁)
      · simp [h3, h12] at h

/-- Faithfulness: System transfer amount equals bytes at offset 4. -/
theorem decodeSystem_amount
    (data : ByteArray) (lamports : UInt64)
    (h : decodeSystem data = DecodeResult.ok (SystemDecoded.transfer lamports)) :
    readU64 data 4 = some lamports := by
  cases hOp : readU32 data 0 with
  | none => simp [decodeSystem, hOp] at h
  | some op =>
    by_cases hop : op = 2
    · simp [decodeSystem, hOp, hop] at h
      by_cases h₁ : data.size < 12
      · simp [h₁] at h
      · by_cases h₂ : data.size > 12
        · simp [h₁, h₂] at h
        · cases hr : readU64 data 4 with
          | none => simp [h₁, h₂, hr] at h
          | some v =>
            simp [h₁, h₂, hr] at h
            cases h
            rfl
    · simp [decodeSystem, hOp, hop] at h

/-- Faithfulness: SPL transfer amount equals bytes at offset 1. -/
theorem decodeToken_amount
    (data : ByteArray) (amount : UInt64)
    (h : decodeToken data = DecodeResult.ok (TokenDecoded.transfer amount)) :
    readU64 data 1 = some amount := by
  by_cases hz : data.size = 0
  · simp [decodeToken, hz] at h
  · simp [decodeToken, hz] at h
    by_cases h3 : data.get! 0 = 3
    · simp [h3] at h
      by_cases h₁ : data.size < 9
      · simp [h₁] at h
      · by_cases h₂ : data.size > 9
        · simp [h₁, h₂] at h
        · cases hr : readU64 data 1 with
          | none => simp [h₁, h₂, hr] at h
          | some v =>
            simp [h₁, h₂, hr] at h
            cases h
            rfl
    · by_cases h12 : data.get! 0 = 12
      · simp [h3, h12] at h
        by_cases h₁ : data.size < 10
        · simp [h₁] at h
        · by_cases h₂ : data.size > 10
          · simp [h₁, h₂] at h
          · cases hr : readU64 data 1 with
            | none => simp [h₁, h₂, hr] at h
            | some v => simp [h₁, h₂, hr] at h
      · simp [h3, h12] at h

/-- Faithfulness: checked transfer amount and decimals byte. -/
theorem decodeToken_checked_fields
    (data : ByteArray) (amount : UInt64) (decimals : UInt8)
    (h : decodeToken data = DecodeResult.ok (TokenDecoded.transferChecked amount decimals)) :
    readU64 data 1 = some amount ∧ data.get! 9 = decimals := by
  by_cases hz : data.size = 0
  · simp [decodeToken, hz] at h
  · simp [decodeToken, hz] at h
    by_cases h3 : data.get! 0 = 3
    · simp [h3] at h
      by_cases h₁ : data.size < 9
      · simp [h₁] at h
      · by_cases h₂ : data.size > 9
        · simp [h₁, h₂] at h
        · cases hr : readU64 data 1 with
          | none => simp [h₁, h₂, hr] at h
          | some v => simp [h₁, h₂, hr] at h
    · by_cases h12 : data.get! 0 = 12
      · simp [h3, h12] at h
        by_cases h₁ : data.size < 10
        · simp [h₁] at h
        · by_cases h₂ : data.size > 10
          · simp [h₁, h₂] at h
          · cases hr : readU64 data 1 with
            | none => simp [h₁, h₂, hr] at h
            | some v =>
              simp [h₁, h₂, hr] at h
              exact ⟨congrArg some h.1, h.2⟩
      · simp [h3, h12] at h

/-- Opcode-2 System buffers that are not exactly 12 bytes are rejected. -/
theorem decodeSystem_rejects_nonexact
    (data : ByteArray) (hOp : readU32 data 0 = some 2) (hne : data.size ≠ 12) :
    decodeSystem data = DecodeResult.err DecodeError.truncated
    ∨ decodeSystem data = DecodeResult.err DecodeError.leftover := by
  unfold decodeSystem
  rw [hOp]
  by_cases h₁ : data.size < 12
  · left; simp [h₁]
  · right
    have h₂ : data.size > 12 := Nat.lt_of_le_of_ne (Nat.ge_of_not_lt h₁) (Ne.symm hne)
    simp [h₁, h₂]

/-- Opcode-3 Token buffers that are not exactly 9 bytes are rejected. -/
theorem decodeToken_rejects_nonexact_transfer
    (data : ByteArray) (hnz : data.size ≠ 0) (hOp : data.get! 0 = 3) (hne : data.size ≠ 9) :
    decodeToken data = DecodeResult.err DecodeError.truncated
    ∨ decodeToken data = DecodeResult.err DecodeError.leftover := by
  by_cases hz : data.size = 0
  · exact (hnz hz).elim
  · have hreduce :
        decodeToken data =
          (if data.size < 9 then DecodeResult.err DecodeError.truncated
           else if data.size > 9 then DecodeResult.err DecodeError.leftover
           else
             match readU64 data 1 with
             | none => DecodeResult.err DecodeError.truncated
             | some amount => DecodeResult.ok (TokenDecoded.transfer amount)) := by
      simp [decodeToken, hz, hOp]
    rw [hreduce]
    by_cases h₁ : data.size < 9
    · left; simp [h₁]
    · right
      have h₂ : data.size > 9 := Nat.lt_of_le_of_ne (Nat.ge_of_not_lt h₁) (Ne.symm hne)
      simp [h₁, h₂]

/-- The exact-width gate matches the System transfer size check. -/
theorem system_width_matches_exactWidth (data : ByteArray) :
    (data.size < 12 → exactWidth data.size 12 = DecodeResult.err DecodeError.truncated)
    ∧ (data.size > 12 → exactWidth data.size 12 = DecodeResult.err DecodeError.leftover)
    ∧ (data.size = 12 → exactWidth data.size 12 = DecodeResult.ok ()) := by
  refine ⟨?_, ?_, ?_⟩
  · intro h; simp [exactWidth, h]
  · intro h; simp [exactWidth, Nat.lt_asymm h, h]
  · intro h; simp [exactWidth, h]

end TxDecoder
