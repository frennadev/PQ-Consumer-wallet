import Lake
open Lake DSL

package «tx-decoder» where
  -- Pure Lean 4. No Mathlib: keeps CI light and the claim surface small.

@[default_target]
lean_lib TxDecoder
