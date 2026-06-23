# TODO

## Frontend: Wire up Cognito authentication for API calls

The API Gateway endpoints now require a valid Cognito ID token via the `Authorization` header. The frontend (`apiService.js`) currently makes unauthenticated requests and will receive `401 Unauthorized` responses after the CDK change deploys.

### What needs to happen

- Install an auth library (e.g. `amazon-cognito-identity-js` or AWS Amplify Auth)
- Add a login/signup flow to `App.js` (the Cognito env vars `REACT_APP_USER_POOL_ID` and `REACT_APP_USER_POOL_CLIENT_ID` are already passed at build time)
- Update `apiService.js` to attach the ID token as `Bearer <token>` in the `Authorization` header on every API call
- Handle token refresh and expired-session redirects
