# Chatcord

Un mini chat façon Discord : on choisit un pseudo et on discute. Pas d'email, pas de mot de passe, pas de vérification.

## Fonctionnalités

- Connexion avec un simple pseudo (2 à 20 caractères)
- Canaux publics (`#general` et `#random` au départ), création de nouveaux canaux avec le bouton `+`
- Messages privés entre deux personnes, avec indicateur en ligne
- Messages en temps réel, badges de messages non lus
- Historique conservé (500 messages par conversation)
- Aucune dépendance : seulement Node.js

## Lancer en local

Il faut Node.js 18 ou plus.

```
node server.js
```

Puis ouvrir http://localhost:3000

Pour changer le port :

```
PORT=8080 node server.js
```

Sous Windows PowerShell : `$env:PORT=8080; node server.js`

## Variables d'environnement

| Variable   | Défaut              | Rôle                                   |
|------------|---------------------|----------------------------------------|
| `PORT`     | `3000`              | Port d'écoute                          |
| `DATA_DIR` | dossier du projet   | Dossier où `data.json` est sauvegardé  |

## Mettre en ligne

Le projet contient un `Dockerfile`, donc il se déploie sur Render, Railway ou Fly.

1. Mettre le code sur GitHub.
2. Créer un Web Service sur l'hébergeur à partir du repo.
3. Pour garder l'historique et les pseudos entre deux déploiements, monter un disque sur `/data`. Sans disque, les données sont effacées à chaque redéploiement.

## Structure

```
chatcord/
├── server.js        serveur HTTP + temps réel (SSE)
├── public/
│   └── index.html   interface
├── package.json
├── Dockerfile
└── README.md
```

## Limites

- Un pseudo pris est verrouillé : la seule preuve que c'est toi est un jeton stocké dans ton navigateur. Si tu le perds, tu perds le pseudo.
- Les messages privés sont invisibles pour les autres utilisateurs, mais stockés en clair sur le serveur. Ils ne sont pas chiffrés.
- Conçu pour quelques centaines d'utilisateurs sur un seul processus. Au-delà, il faut une vraie base de données.
- Limite anti-spam : 5 messages toutes les 5 secondes par pseudo.
