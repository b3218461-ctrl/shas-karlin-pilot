/**
 * Firebase Config Intake Adapter for Shas Karlin Pilot v16
 * 
 * Provides an isolated bridge that safely consumes Firebase credentials
 * once supplied by the user (Firebase Spark Plan), validating presence
 * without making blind external calls until approved.
 */

class FirebaseConfigIntake {
  constructor(config = {}) {
    this.projectId = config.projectId || process.env.FIREBASE_PROJECT_ID;
    this.clientEmail = config.clientEmail || process.env.FIREBASE_CLIENT_EMAIL;
    this.privateKey = config.privateKey || process.env.FIREBASE_PRIVATE_KEY;
    this.databaseURL = config.databaseURL || process.env.FIREBASE_DATABASE_URL;
    this.isConfigured = Boolean(this.projectId && (this.databaseURL || this.privateKey));
  }

  validateConfig() {
    const missing = [];
    if (!this.projectId) missing.push('FIREBASE_PROJECT_ID');
    if (!this.databaseURL && !this.privateKey) missing.push('FIREBASE_DATABASE_URL or FIREBASE_PRIVATE_KEY');
    
    return {
      valid: missing.length === 0,
      missing,
      projectId: this.projectId ? this.projectId : null,
      hasKey: Boolean(this.privateKey),
      hasDbUrl: Boolean(this.databaseURL)
    };
  }

  getAdapter() {
    if (!this.isConfigured) {
      throw new Error('FIREBASE_NOT_CONFIGURED: Supply Firebase credentials via environment or config object before initializing live adapter.');
    }
    // Return live adapter wrapper (placeholder for external SDK invocation)
    return {
      projectId: this.projectId,
      ready: true,
      mode: 'live-spark-isolated'
    };
  }
}

module.exports = {
  FirebaseConfigIntake
};
