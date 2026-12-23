# Liaison locale LAT Charts – Test.94 (simulation uniquement)
LAT Charts utilise GET http://127.0.0.1:47820/tracker/traffic. Le serveur
ATC est exclusivement lié à 127.0.0.1. La route refuse Origin, un Host
différent de 127.0.0.1:47820 et toute adresse cliente non-loopback.
La réponse est un instantané mémoire minimal, pas une demande SimConnect
et pas un accès aux clés, au journal, aux plans complets ou au pilote.
Le cache est établi depuis les contacts effectivement confirmés par la
télémétrie MSFS et utilisés dans le cycle normal du contrôleur. Toute
nouvelle rotation doit d’abord recevoir son propre cycle trafic ; la
déconnexion ou un contexte expiré rend les données indisponibles.
La lecture ne connecte pas le Copilote et ne peut pas commander les avions.
Schéma v1 : app ATC, source msfs, status, flight (indicatif, départ,
destination, génération OFP ms), observedAt, ownship, traffic (ID objet,
indicatif, position/altitude géométrique/vitesse/cap/sol, source,
historical, timestamp MSFS). Les sources adsb-history sont historiques :
leur position affichée est celle du modèle MSFS simulé, pas un avion
live ; aucun vol prévu ou contact radar non injecté n’est transmis.
Une version de LAT Charts compatible doit comparer le même OFP et sa
propre télémétrie fraîche. Désactivation possible dans LAT Charts.
