/**
 * Previously blocked console methods in production and printed noisy
 * "Perga Console Access Restricted" warnings. That is not real security
 * (DevTools can restore console) and it hides useful production diagnostics.
 * Real protection is CSP / Helmet on the server.
 */
const ConsoleGuard: React.FC = () => null;

export default ConsoleGuard;
