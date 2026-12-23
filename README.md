<div dir="rtl">

# پُل‌راه (PolRah)

[English](README.en.md)

پنل وب و سرور تونل برای شبکه خانه یا دفتر کوچک، با یک یا چند مودم. گره‌ها را از اشتراک‌های خودتان می‌گیرد، سالم‌ها را پیدا می‌کند و برای هر کشور یک تونل ثابت (socks5) می‌سازد. اگر گره یا مودمی قطع شود، تونل خودش روی گره یا مودم دیگر می‌رود. روتر OpenWrt اختیاری است: با آن همه دستگاه‌های شبکه بدون تنظیم از تونل می‌روند و سایت‌های ایرانی مستقیم می‌مانند.

پُل‌راه سرور یا اشتراک نمی‌دهد. لینک اشتراک یا گره را خودتان باید داشته باشید.

![داشبورد و نقشه شبکه](docs/dashboard.png)

## چه کار می‌کند
- اشتراک و گره دستی: vless، vmess، trojan، shadowsocks، hysteria2، wireguard، AmneziaWG و socks5
- یک تا چهار مودم، با اولویت، جابه‌جایی خودکار و مصرف جدا
- تونل برای هر کشور، تونل نام‌دار، زنجیره دو گره و تونل پشتیبان
- آزمون گره، سرعت، مسیر سرورهای دلخواه (پینگ، MTU، اتصال) و خروجی واقعی هر تونل
- با روتر: قانون مسیریابی برای سایت و دستگاه، kill switch، DNS جدا، اتصال‌های زنده و مصرف هر دستگاه
- پشتیبان و بازگردانی تنظیمات

## تصویرها
داده‌های تصویرها ساختگی است.

**تونل‌ها:** گره فعال، تأخیر، پایداری روی هر مودم و تونل پشتیبان

![تونل‌ها](docs/tunnels.png)

**مسیریابی:** هر سایت از کجا برود (با روتر)

![مسیریابی](docs/routing.png)

**گره‌ها:** آزمون و پایداری هر گره روی هر مودم

![گره‌ها](docs/nodes.png)

**آزمون مسیر سرور:** پینگ، MTU، اتصال و سرعت از هر مودم

![آزمون مسیر سرور](docs/server-test.png)

**روی گوشی**

<img src="docs/phone.png" width="300" alt="صفحه تونل‌ها روی گوشی">

## نیازها
**سرور تونل:** Debian یا Ubuntu با systemd، پردازنده x86-64، کاربر root. ماشین مجازی، کانتینر یا یک رایانه کوچک کافی است. برای هر مودم اضافه یک کارت شبکه (یا کارت مجازی) لازم است.

**روتر (اختیاری):** OpenWrt 25.12 یا تازه‌تر (با apk)، پردازنده x86-64 یا arm64.

## نصب سرور
با کاربر root:

</div>

```bash
apt-get install -y curl
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

<div dir="rtl">

در پایان، نشانی پنل و رمز نخست نشان داده می‌شود. رمز فقط همان یک بار دیده می‌شود. در اولین ورود، راهنمای چهار مرحله‌ای رمز تازه، مودم‌ها، اشتراک و روتر را می‌پرسد؛ فقط رمز اجباری است.

اگر گیت‌هاب باز نمی‌شود، نصب را از یک پروکسی بگذرانید:

</div>

```bash
export ALL_PROXY=socks5h://192.168.1.50:10808
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

<div dir="rtl">

یا فایل فشرده مخزن را خودتان به سرور ببرید، باز کنید و `bash mihomo/xray/install.sh` را اجرا کنید. اگر `xray` و `mihomo` از پیش در `/usr/local/bin` باشند، نصب آن دو را دانلود نمی‌کند.

## نصب روتر (اختیاری)
روی روتر، با نشانی سرور تونل خودتان:

</div>

```sh
wget -qO- http://SERVER:8780/app/router.tgz | tar xz -C /tmp && sh /tmp/nucpanel-inst/install-nucpanel.sh
```

<div dir="rtl">

در پایان یک `TOKEN` نشان داده می‌شود. آن را با نشانی روتر در پنل وارد کنید. تا وقتی در پنل دکمه «هدایت همه دستگاه‌ها» را نزنید، هیچ ترافیکی به تونل نمی‌رود. پیش از نصب از روتر پشتیبان بگیرید.

## به‌روزرسانی
همان دستور نصب را دوباره اجرا کنید، اول روی سرور و بعد روی روتر. فقط فایل‌های برنامه عوض می‌شوند؛ تنظیمات، تونل‌ها، درگاه‌ها و رمزها می‌مانند. پیش از آن از زبانه تنظیمات فایل پشتیبان بگیرید.

## برگشت به نسخه پیش
نشانی فایل فشرده همان نسخه (شناسه کامیت) را بدهید:

</div>

```bash
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | POLRAH_URL=https://codeload.github.com/akmfad1/polrah/tar.gz/COMMIT bash
```

<div dir="rtl">

## حذف
روی روتر:

</div>

```sh
/etc/init.d/nuctun stop
for s in nuctun nucpanel wanfailover; do /etc/init.d/$s stop; /etc/init.d/$s disable; done
for g in claude chatgpt gemini; do killswitch off $g; done
sed -i '/nuctun-geo/d' /etc/crontabs/root
```

<div dir="rtl">

روی سرور (خط آخر همه تنظیمات و رمزها را پاک می‌کند):

</div>

```bash
systemctl disable --now nucpanel-v2ray-api nucpanel-v2ray-update.timer nucpanel-v2ray nucpanel-awg nucpanel-net
rm -f /etc/systemd/system/nucpanel-* /usr/local/sbin/v2ray-{api,update,core,check}
rm -rf /usr/share/nucpanel-v2ray /etc/mihomo /var/lib/mihomo
```

<div dir="rtl">

## امنیت
- پنل با HTTP ساده روی شبکه داخلی کار می‌کند. درگاه 8780 و درگاه‌های socks را به اینترنت باز نکنید. از بیرون فقط با VPN وصل شوید.
- فایل پشتیبان رمزگذاری نشده است و نشانی اشتراک‌ها، لینک گره‌ها و رمز تونل‌ها را دارد.
- رمزها و لینک‌ها روی سرور در `/etc/mihomo` با دسترسی فقط root می‌ماند.
- kill switch در روتر تازه خاموش است. اگر سایتی هرگز نباید مستقیم باز شود، آن را در پنل روشن کنید.
- اگر مشکل امنیتی پیدا کردید، در Issue فقط همین را بنویسید، بدون جزئیات، و راه تماس خصوصی بخواهید.

## چه چیز آزموده نشده
آزموده شده: Debian 13 در کانتینر Proxmox با دو مودم واقعی، و روتر OpenWrt روی x86-64.

آزموده نشده: Ubuntu، ماشین مجازی کامل، روتر arm64، روتر تازه با دو مودم، و مودم روی کارتی که سیستم هیچ تنظیمی برایش ندارد.

## نام‌ها
سرویس‌ها و مسیرها نام قدیمی `nucpanel`، `nuctun` و `/etc/mihomo` را دارند. تونل‌ها با xray کار می‌کنند و mihomo فقط برای گره‌های AmneziaWG است.

## مجوز
MIT. برنامه‌های دیگران: [THIRD-PARTY.md](THIRD-PARTY.md)

</div>
