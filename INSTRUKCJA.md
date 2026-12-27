# Żartofon - instrukcja

## A. Uruchom tryb demo (bez kont i opłat)
1. Zainstaluj Node.js (wersja 20 lub nowsza) ze strony nodejs.org.
2. Rozpakuj plik zip.
3. Otwórz terminal (w Windows: wiersz polecenia) w folderze `zartofon`.
4. Wpisz: `node server.js`
5. Otwórz w przeglądarce: http://localhost:3000

## Za darmo (tylko na próbę)
Stale darmowej usługi nie znalazłem. Można użyć darmowych środków na start w Twilio i Vapi.
Konto próbne Twilio dzwoni tylko na zweryfikowane numery (do 5), może ograniczać kraj
do kraju rejestracji i odtwarza na początku komunikat o koncie próbnym.
Zweryfikuj numer w Twilio (Verified Caller IDs) i wykonaj kroki z części B.

## B. Włącz prawdziwe połączenia
1. Twilio (twilio.com): załóż konto i kup numer z obsługą głosu (Voice).
   - Włącz dzwonienie do Polski: Voice > Settings > Geo permissions.
   - Konto próbne dzwoni tylko na numery wcześniej zweryfikowane w Twilio.
2. Vapi (vapi.ai): załóż konto, w Phone Numbers zaimportuj numer z Twilio.
   Darmowy numer Vapi nie nadaje się: nie wykona połączenia do Polski.
3. Skopiuj plik `.env.example`, nazwij kopię `.env` i uzupełnij:
   - VAPI_API_KEY - klucz prywatny (Private key) z Vapi
   - VAPI_PHONE_NUMBER_ID - ID zaimportowanego numeru
   - APP_PASSWORD - własne długie hasło
4. Uruchom ponownie `node server.js`. Żółty komunikat o trybie demo zniknie.
5. Pierwszy telefon zrób na własny numer.

Vapi i Twilio pobierają opłaty za połączenia. Sprawdź cenniki i ustaw limit wydatków.

## C. Strona w internecie (np. Render)
1. Wrzuć folder do prywatnego repozytorium na GitHubie (bez pliku `.env`).
2. Na render.com wybierz New > Web Service i wskaż repozytorium.
3. Build command: `npm install`, Start command: `npm start`.
4. W Environment dodaj te same trzy zmienne co w `.env`.

## Zabezpieczenia
- AI zawsze przedstawia się na początku jako AI.
- Na ten sam numer można zadzwonić raz na 10 minut. Strona jest chroniona hasłem.
- Rozmowa trwa najwyżej 3 minuty. Nagrywanie dźwięku jest wyłączone, ale zapis tekstowy powstaje.
- Liczniki limitów zerują się po restarcie serwera.

## Gdy coś nie działa
- "Nie udało się zadzwonić: ..." - po dwukropku jest komunikat z Vapi (zwykle zły klucz, ID numeru lub brak środków).
- Jeśli Vapi odrzuci nazwę modelu, dodaj w `.env` np. `VAPI_MODEL=gpt-4o-mini`.
- Testy programu: `npm test`
