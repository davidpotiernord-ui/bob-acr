const express = require("express");
const db = require("../services/db");

const router = express.Router();

router.get("/status", async (req, res) => {
  try {
    await db.query("SELECT 1");
    res.json({
      status: "ok",
      service: "bob-api-gateway",
      database: "connected",
    });
  } catch (err) {
    console.error("Erreur /api/status:", err.message);
    res.status(500).json({
      status: "error",
      message: "Service unavailable",
    });
  }
});

module.exports = router;
