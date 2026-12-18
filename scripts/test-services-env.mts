// Imported first by the checks: the addresses of the services the app talks to, on example.com,
// set before any electron module reads them. The values of the local file never reach a test.
process.env.KAONA_API_URL = "https://api.example.com";
process.env.KAONA_OS_URL = "https://www.example.com";
process.env.KAONA_ID_APPROVE_PAGE = "id.example.com/approve";
