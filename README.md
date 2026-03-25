# Téléchargeur YouTube (interface web)

Colle un lien **vidéo**, **playlist** ou **chaîne** YouTube, choisis le format (**MP3** ou **MP4**), et enregistre les fichiers **sur ton ordinateur**. Rien n’est envoyé sur un serveur distant : tout se passe chez toi.

---

## En bref

| Tu veux… | Fais ça |
|----------|---------|
| Lancer l’app sans te prendre la tête | Ouvre un terminal dans ce dossier et lance `./bin/youtube-downloader` (voir [Démarrage le plus simple](#démarrage-le-plus-simple)) |
| Développer ou modifier le code | `npm run dev` — interface et API en mode développement |
| Une seule adresse dans le navigateur | `npm run start:app` puis ouvre **http://127.0.0.1:8787** |

---

## Ce qu’il te faut sur la machine

Avant la première utilisation, installe ces trois éléments (gratuits) :

1. **[Node.js](https://nodejs.org/)** — version **18 ou plus récente** (LTS recommandé).  
   *Sans Node, l’application ne peut pas tourner.*

2. **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — petit programme en ligne de commande qui récupère les flux vidéo/audio.  
   *Il doit être utilisable depuis le terminal (`yt-dlp` dans le PATH), ou tu peux indiquer son chemin avec la variable d’environnement `YT_DLP_PATH`.*

3. **[ffmpeg](https://ffmpeg.org/)** — nécessaire surtout pour les **MP4** (assemblage vidéo + audio en un seul fichier).

> **Astuce** : si tu as déjà un environnement Python avec `yt-dlp` dans un dossier `venv` à côté du projet, le serveur peut le détecter automatiquement (même logique que les anciens scripts du dépôt).

Exemple si `yt-dlp` n’est pas dans le PATH :

```bash
export YT_DLP_PATH="/chemin/vers/ton/yt-dlp"
```

---

## Démarrage le plus simple

1. Ouvre le **Terminal** (macOS : *Applications → Utilitaires → Terminal*).

2. Va dans le dossier du projet :

   ```bash
   cd "/chemin/vers/web-downloader"
   ```

3. La **première fois seulement**, rends le script exécutable et lance l’install (dépendances + raccourci optionnel) :

   ```bash
   chmod +x install youtube-dl bin/youtube-downloader
   ./install
   ```

   L’install peut ajouter `~/bin` à ton PATH et créer la commande `youtube-dl` qui pointe vers cette app.

4. Pour **ouvrir l’application** :

   ```bash
   ./bin/youtube-downloader
   ```

   Le script installe ce qui manque, compile l’interface si besoin, démarre le serveur et ouvre ton navigateur. Pour **arrêter** : bouton **Éteindre le serveur** dans la page, ou **Ctrl+C** dans le terminal.

Tu peux aussi utiliser `./youtube-dl` à la racine de `web-downloader`, ou `npm run open:app`, qui font la même chose.

---

## Autres façons de lancer

### Mode développement (deux ports)

Utile si tu modifies le code React ou le serveur :

```bash
cd web-downloader
npm install
npm run install-all
npm run dev
```

- **Interface** : [http://localhost:5173](http://localhost:5173)  
- **API** : [http://localhost:8787](http://localhost:8787)

### Tout sur un seul port (build + serveur)

Après `npm run install-all` :

```bash
npm run start:app
```

Puis ouvre **http://127.0.0.1:8787** : le serveur sert à la fois l’interface compilée et l’API (pas de réglage CORS). Le bouton **Éteindre le serveur** permet d’arrêter proprement le processus Node.

### Installation sans le script `./install`

```bash
cd web-downloader
npm install
npm run install-all
```

Ensuite utilise `npm run dev`, `npm run start:app` ou `./bin/youtube-downloader` comme ci-dessus.

---

## Utiliser l’application

1. Colle une URL YouTube (vidéo unique, playlist ou page chaîne).
2. Choisis **MP3** (audio) ou **MP4** (vidéo).
3. Pour une chaîne ou une playlist, une liste de vidéos s’affiche : coche celles que tu veux, puis lance le téléchargement.
4. À la fin, le navigateur te propose d’**enregistrer le fichier** (souvent dans ton dossier **Téléchargements** — selon les réglages du navigateur).

Si quelque chose bloque (port déjà utilisé, `yt-dlp` introuvable), regarde les messages dans le terminal : ils indiquent souvent la cause.

---

## Démo sur Vercel (interface seule)

Tu peux déployer ce dossier sur **Vercel** pour montrer l’interface, mais **le vrai téléchargement ne fonctionne pas** sur Vercel : il faut le serveur local + `yt-dlp`.

Dans les variables d’environnement de build Vercel, ajoute :

- `VITE_VERCEL_DEMO` = `true`

Sans cela, la page déployée essaierait d’appeler une API inexistante sur le même domaine.

---

## À savoir

- **Confidentialité** : les traitements passent par **ton** ordinateur (Node + `yt-dlp`). Une page web hébergée ailleurs ne peut pas remplacer ce serveur pour télécharger depuis YouTube de la même manière.
- **Légalité** : respecte le droit d’auteur et les conditions d’utilisation des plateformes ; cet outil est fourni pour un usage personnel et responsable.

---

## Pour aller plus loin (technique)

| Variable / sujet | Rôle |
|------------------|------|
| `YT_DLP_PATH` | Chemin absolu vers l’exécutable `yt-dlp` si non trouvé dans le PATH |
| `YTDL_ALLOW_SHUTDOWN=1` | Autorise l’arrêt du serveur depuis l’interface (déjà utilisé par `start:app` et `bin/youtube-downloader`) |
| `PORT` | Port du serveur API (défaut souvent **8787**) |

Structure du dépôt : dossier **`client`** (React / Vite), dossier **`server`** (Express + jobs `yt-dlp`), script **`bin/youtube-downloader`** pour lancer l’app comme une petite application bureau via le navigateur.
