// The prototype's JS modules (vendor/tasky-app/src, read-only spec), imported
// by parity tests and scripts only. They have no types: everything is `any`,
// and the tests compare their outputs with the typed ports.
declare module "@prototype/*";
