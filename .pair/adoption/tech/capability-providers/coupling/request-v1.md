# Map the reviewed diff to the specialist request

The installed specialist declares one native input named `change`. Select the slot's `diff` input for that port. The caller supplies the original reviewed diff and owns the diff scope.

Return the following JSON envelope.

```json
{"status":"ok","outputs":{"change":"diff"}}
```
