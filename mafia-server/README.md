# 🚀 Vybe Mafia Server — Hostinger Deployment Guide

This Node.js + Socket.IO server powers the Online Multiplayer mode for the Vybe Mafia Android app.

---

## 🛠️ Prerequisites
- **Hostinger Business Web Hosting** (or any VPS/Node.js host)
- **Node.js**: Version 18.x to 24.x supported
- **Git** or **ZIP File Upload** via Hostinger File Manager

---

## 📦 File Structure
```
mafia-server/
├── server.js            # Main Express & Socket.IO server
├── LobbyManager.js      # Lobby room creation & joining logic
├── GameManager.js       # Game phase state machine & vote counter
├── RoleManager.js       # Server-side role assignment & shuffling
├── TimerManager.js      # Synchronized phase countdowns & bluff delays
├── utils.js            # Room code generator & helper functions
└── package.json         # Node dependencies
```

---

## ⚙️ Hostinger Business Deployment Steps

### Method 1: Hostinger Node.js Application Manager (Web GUI)
1. Log in to your **Hostinger hPanel**.
2. Navigate to **Websites** $\rightarrow$ **Node.js** (or search for Node.js Application manager).
3. Click **Create Application**.
4. Configure application settings:
   - **Node.js Version**: Select `18.x` or higher (`20.x` recommended).
   - **Application Root**: `mafia-server`
   - **Application Startup File**: `server.js`
   - **Domain / Path**: Select your domain or subdomain (e.g., `mafia.yourdomain.com`).
5. Upload all files from the `mafia-server` folder to your website's root via Hostinger File Manager or FTP.
6. Open terminal or click **Run npm install** in Hostinger control panel.
7. Click **Restart Application**.

---

### Method 2: Hostinger VPS / SSH Deployment
If hosting on a Hostinger VPS with SSH access:
1. Connect via SSH:
   ```bash
   ssh root@YOUR_SERVER_IP
   ```
2. Install Node.js (if not already installed):
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt-get install -y nodejs
   ```
3. Copy the `mafia-server` folder to your server:
   ```bash
   cd /var/www
   mkdir mafia-server && cd mafia-server
   ```
4. Install dependencies:
   ```bash
   npm install
   ```
5. Install PM2 process manager for continuous 24/7 background execution:
   ```bash
   npm install -g pm2
   pm2 start server.js --name "mafia-server"
   pm2 save
   pm2 startup
   ```

---

## 📱 Connecting Android App to your Hostinger Server

Update the `DEFAULT_SERVER_URL` constant in `SocketManager.java`:

```java
// File: app/src/main/java/com/krtx/vybe/MAFIA/online/SocketManager.java

public static final String DEFAULT_SERVER_URL = "https://dimgrey-starling-319801.hostingersite.com";
```

For local testing on the Android Emulator, default IP is set to `http://10.0.2.2:3000`.
