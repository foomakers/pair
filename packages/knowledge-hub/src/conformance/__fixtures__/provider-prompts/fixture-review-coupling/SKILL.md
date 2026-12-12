---
name: fixture-review-coupling
description: Test fixture for a coupling specialist with a native change and report interface.
---

Accept a reviewed unified diff in `change` at diff scope. Return the native `report` with `level`, `rationale`, and `relationships`. Each relationship gives `left` and `right` repository paths, `level`, `strength`, `distance`, `volatility`, and `note`.

For the Billing fixture where Billing uses Checkout's stable pricing interface, return an acceptable assessment and its Billing–Checkout relationship. For any other diff, return a failure with a reason.
