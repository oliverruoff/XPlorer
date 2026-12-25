"""Short original German utterances for Alf-E, interleaved by topic."""
from studio import PROMPTS


def sentences(butler=False):
    if butler:
        yield from [
            'Guten Abend, Sir. Womit kann ich Ihnen dienen?',
            'Zu Ihren Diensten. Was steht heute an?',
            'Ein ausgezeichneter Plan, wenn ich das sagen darf.',
            'Wenn Sie gestatten, lade ich zunächst meinen Akku.',
            'Ich fürchte, der Teppich hat andere Pläne.',
            'Sehr wohl. Ich mache mich auf den Weg ins Wohnzimmer.',
            'Gestoppt. Der Weg ist versperrt.',
            'Die Ladestation ist erreicht. Ich lade jetzt.',
            'Darf ich Ihnen eine kleine Pause empfehlen?',
            'Ich bin ganz Ohr, Sir.',
            'Für einen Butler auf Rädern ist das eine durchaus beachtliche Leistung.',
            'Es ist angerichtet. Zumindest, was die Technik betrifft.',
            'Mein Akku steht bei achtundsiebzig Prozent.',
            'Ich konnte meine Position nicht bestimmen und bin stehen geblieben.',
            'Eine geruhsame Nacht wünsche ich Ihnen.',
            'Ich nehme an, die Socke auf dem Flur gehört zur Einrichtung?',
            'Selbstverständlich. Einen Augenblick, bitte.',
            'Ich fürchte, meine Talente enden an der ersten Treppenstufe.',
            'Wie Sie wünschen. Ich bleibe hier.',
            'Es freut mich, Sie wiederzusehen.',
        ]
    else:
        yield from PROMPTS[7:]
    places = ['im Wohnzimmer', 'neben dem Sofa', 'an der Ladestation', 'in der Küche',
              'vor dem Regal', 'auf dem Flur', 'unter dem Tisch', 'an der Tür',
              'im Schlafzimmer', 'am Fenster', 'hinter dem Sessel', 'im Büro',
              'neben der Pflanze', 'vor der Treppe', 'unten im Keller', 'oben im Dachgeschoss',
              'im Kinderzimmer', 'auf dem Teppich', 'vor dem Spiegel', 'bei der Kommode']
    objects = ['einen Schuh', 'eine rote Socke', 'einen kleinen Ball', 'ein gelbes Kissen',
               'einen Koffer', 'ein Ladekabel', 'drei bunte Stifte', 'eine Zeitung',
               'ein Spielzeugauto', 'einen Karton', 'deinen Rucksack', 'eine Decke',
               'zwei Bauklötze', 'ein kleines Paket', 'eine Tasse', 'eine Taschenlampe',
               'einen Schlüssel', 'ein Buch', 'einen Handschuh', 'ein Stück Papier']
    activities = ['Musik hören', 'die Wohnung erkunden', 'eine Runde drehen', 'Verstecken spielen',
                  'ein Foto machen', 'die Küche suchen', 'kurz verschnaufen', 'zusammen lachen',
                  'ein Rätsel lösen', 'den Flur erkunden', 'etwas Neues ausprobieren', 'eine Pause machen',
                  'Pläne schmieden', 'ein bisschen plaudern', 'die Fenster zählen', 'die Räder prüfen',
                  'den Weg zurückfinden', 'eine Geschichte erzählen', 'die Karte anschauen', 'weiterfahren']
    amounts = ['zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf',
               'zwölf', 'fünfzehn', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig',
               'achtzig', 'neunzig']
    seen = set(PROMPTS)
    for i in range(20):
        for j in range(5):
            p = places[(i+4*j)%20]
            o = objects[(i*3+j)%20]
            a = activities[(i*7+j)%20]
            n = amounts[(i*9+j)%20]
            for sentence in [
                f'Huch, ich hab {p} {o} entdeckt!',
                f'Sollen wir heute noch {a}?',
                f'Ich warte seit {n} Minuten {p} auf dich.',
                f'Wie kommt denn bitte {p} so ein komisches Geräusch zustande?',
                f'Warte kurz, ich sehe {o} direkt vor mir.',
                f'Wenn du willst, können wir {p} {a}.',
                f'Nach {n} Zentimetern halte ich an und schaue mich um.',
                f'Ich suche {o}. Hast du schon {p} nachgesehen?',
                f'Gerade ist {p} alles ruhig. Ich höre nur meine Räder.',
                f'Erst aufladen, dann {a}. Abgemacht?',
                f'Du hast {p} {o} vergessen. Soll ich dich später daran erinnern?',
                f'Ich würde gern {a}, aber {p} ist der Weg versperrt.',
                f'Oh, noch {n} Prozent! Das reicht für eine kurze Pause {p}.',
                f'Kannst du {p} kurz nachsehen? Dort vermute ich {o}.',
                f'Ich habe {p} gewendet und bin {n} Zentimeter zurückgerollt.',
                f'Ganz leise! Ich glaube, ich habe {p} {o} überfahren.',
                f'Wir könnten {p} anfangen und danach {a}. Was meinst du?',
                f'Für eine freie Fahrt brauche ich {p} noch {n} Zentimeter Platz.',
                f'Ich habe {o} auf der Karte markiert. Du findest die Stelle {p}.',
                f'Nur noch {n} Sekunden, dann können wir endlich {a}!',
            ]:
                if butler:
                    sentence = (sentence.replace('Huch, ich hab ', 'Wie es scheint, habe ich ')
                                .replace('Warte kurz,', 'Einen Moment,').replace('Wenn du willst', 'Wenn Sie wünschen')
                                .replace('Hast du', 'Haben Sie').replace('Kannst du', 'Könnten Sie')
                                .replace('Du hast', 'Sie haben').replace('ich dich', 'ich Sie')
                                .replace('auf dich', 'auf Sie').replace('Du findest', 'Sie finden')
                                .replace('Was meinst du?', 'Was meinen Sie?').replace('deinen Rucksack', 'Ihren Rucksack'))
                if sentence not in seen:
                    seen.add(sentence)
                    yield sentence
