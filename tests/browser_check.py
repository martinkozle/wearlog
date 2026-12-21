"""Browser smoke test: local Worker, temporary storage, optional system Chromium."""
from playwright.sync_api import sync_playwright, expect
from pathlib import Path
import os, re, subprocess, tempfile, atexit, time, urllib.request, base64
sandbox = tempfile.TemporaryDirectory()
atexit.register(sandbox.cleanup)
process = subprocess.Popen(['node', 'scripts/test-runtime.mjs'], cwd=Path(__file__).resolve().parents[1], env={**os.environ, 'PORT':'8765','TEST_STATE':sandbox.name}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(process.terminate)
for attempt in range(100):
    try:
        urllib.request.urlopen('http://localhost:8765/api/health'); break
    except OSError:
        time.sleep(0.1)
else:
    raise RuntimeError('Test server did not start')

def saved(page):
    expect(page.locator('#status')).to_have_attribute('data-state','saved',timeout=15000)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_EXECUTABLE','/usr/bin/chromium') or None, args=['--no-sandbox'])
    context = browser.new_context(viewport={'width':390,'height':844}, is_mobile=True, has_touch=True, service_workers='allow')
    page = context.new_page()
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto('http://localhost:8765'); saved(page)
    page.evaluate('navigator.serviceWorker.ready'); page.reload(); saved(page)
    assert page.locator('#sync').count()==0
    assert page.locator('footer').count()==0
    assert 'remembered' not in page.locator('body').inner_text()
    page.locator('#add').click()
    assert page.locator('#photo-hint').count()==0
    with page.expect_file_chooser() as chooser:
        page.locator('#upload-area').tap()
    assert chooser.value.is_multiple
    with page.expect_file_chooser() as chooser_from_button:
        page.locator('#choose-photo').tap()
    assert chooser_from_button.value.is_multiple
    photo=page.evaluate('''() => {const c=document.createElement('canvas');c.width=300;c.height=450;const x=c.getContext('2d');x.fillStyle='#708273';x.fillRect(0,0,300,450);x.fillStyle='#e9e4d4';x.fillRect(70,80,160,240);return c.toDataURL('image/png').split(',')[1];}''')
    page.locator('#photo').set_input_files({'name':'shirt.png','mimeType':'image/png','buffer':base64.b64decode(photo)})
    expect(page.locator('#crop')).to_be_visible()
    page.locator('#group').fill('Merino')
    page.locator('#name').fill('Sage merino')
    # iOS avoids automatic focus zoom when text fields are at least 16px.
    assert page.locator('#group').evaluate('el=>parseFloat(getComputedStyle(el).fontSize)') >= 16
    assert page.locator('#group-select').evaluate('el=>parseFloat(getComputedStyle(el).fontSize)') >= 16
    page.locator('#dialog').get_by_role('button',name='Add garment',exact=True).click(); saved(page)
    expect(page.locator('.card')).to_have_count(1)

    # Paste a copied image and reuse the existing group without adding a name.
    page.locator('#add').click()
    expect(page.locator('#group-select')).to_have_value('0')
    expect(page.locator('#new-group-label')).to_be_hidden()
    page.locator('#group-select').select_option('new')
    expect(page.locator('#group')).to_be_focused()
    page.locator('#group-select').select_option('0')
    page.evaluate('''data => {const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'pasted.png',{type:'image/png'}));document.getElementById('dialog').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));}''',photo)
    expect(page.locator('#crop')).to_be_visible()
    context.grant_permissions(['clipboard-read','clipboard-write'])
    page.evaluate('''async data => {const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));await navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})})]);}''',photo)
    page.locator('#paste-photo').click()
    expect(page.locator('#form-error')).to_have_text('')
    page.locator('#dialog').get_by_role('button',name='Add garment',exact=True).click(); saved(page)
    expect(page.locator('.card')).to_have_count(2)
    assert page.locator('.card').nth(1).locator('h3').count()==0
    assert 'Untitled' not in page.locator('body').inner_text()
    # Edit offline, sync a recropped photo, archive, restore and reverse from Activity.
    page.emulate_media(color_scheme='dark')
    original=page.locator('.card img').first.get_attribute('src')
    item=page.locator('.card').first
    item.locator('[data-wear]').first.click()
    saved(page)
    context.set_offline(True)
    item.locator('.photo-button').click()
    page.locator('#edit-garment').click()
    expect(page.locator('#crop')).to_be_visible()
    expect(page.locator('#name')).to_have_value('Sage merino')
    page.locator('#name').fill('Forest tee')
    page.locator('#group-select').select_option('new')
    page.locator('#group').fill('Wool')
    page.locator('#zoom').fill('2')
    page.get_by_role('button',name='Save changes').click()
    expect(page.locator('#dialog-title')).to_have_text('Forest tee')
    page.locator('#close').click()
    expect(page.locator('#dialog')).to_be_hidden()
    page.reload()
    expect(item.locator('h3')).to_have_text('Forest tee')
    expect(item.locator('.group-name')).to_have_text('Wool')
    expect(item.locator('.count')).to_contain_text('1 wear')
    changed=item.locator('img').get_attribute('src')
    assert original!=changed
    context.set_offline(False)
    saved(page)
    viewer=browser.new_page()
    viewer.goto('http://localhost:8765')
    expect(viewer.locator('.card').first.locator('h3')).to_have_text('Forest tee')
    assert viewer.locator('.card img').first.get_attribute('src')==changed
    viewer.close()
    item.locator('.photo-button').click()
    page.locator('.manage summary').click()
    page.locator('#archive-garment').click()
    expect(page.locator('.card')).to_have_count(1)
    page.locator('#open-wardrobes').click()
    page.locator('#archived').click()
    page.locator('[data-unarchive]').click()
    expect(page.locator('.card')).to_have_count(2)
    page.locator('#close').click()
    page.locator('#open-wardrobes').click()
    page.locator('#activity').click()
    expect(page.locator('.activity')).to_contain_text('Edited name, wash group, photo')
    page.locator('[data-reverse]').first.click()
    expect(item.locator('h3')).to_have_text('Sage merino')
    assert item.locator('img').get_attribute('src')==original
    page.locator('[data-reverse]').first.click()
    expect(item.locator('.count')).to_contain_text('0 wears')
    page.locator('#close').click()
    saved(page)
    page.emulate_media(color_scheme='light')
    assert not errors, errors
    # Unknown wears are explicit, can be marked for wash together and survive a reload.
    second=page.locator('.card').last
    second.locator('.photo-button').click()
    page.locator('#past').click()
    page.locator('#unknown').check()
    page.locator('#ready-too').check()
    page.screenshot(path='/tmp/wear-unknown.png',animations='disabled')
    page.get_by_role('button',name='Mark unknown').click()
    expect(page.locator('.detail-summary')).to_contain_text('Unknown wears')
    page.locator('#close').click()
    saved(page)
    page.reload()
    expect(second.locator('.count')).to_have_text('Unknown wears')
    expect(second.locator('.badge')).to_have_text('Ready for wash')
    page.locator('#wash').click()
    expect(page.locator('[name=wash-item]').first).to_be_checked()
    page.get_by_role('button',name='Record wash').click()
    expect(second.locator('.last')).to_have_text('Fresh')
    saved(page)
    first=page.locator('.card').first
    first.get_by_role('button',name='+1 Wear now',exact=True).click(); saved(page)
    expect(first.locator('.count')).to_contain_text('1 wear')
    page.locator('#sort').select_option('least')
    expect(first.locator('.count')).to_contain_text('0 wears')
    page.reload()
    expect(page.locator('#sort')).to_have_value('least')
    expect(first.locator('.count')).to_contain_text('0 wears')
    page.locator('#sort').select_option('oldest')
    expect(first.locator('.count')).to_contain_text('1 wear')
    context.set_offline(True)
    first.get_by_role('button',name='+1 Wear now',exact=True).click()
    expect(first.locator('.count')).to_contain_text('2 wears')
    page.reload()
    expect(first.locator('.count')).to_contain_text('2 wears')
    expect(page.locator('#status')).to_contain_text('1 pending')
    first.locator('[data-detail]').click()
    page.screenshot(path='/tmp/detail.png', animations='disabled')
    page.locator('#past').click()
    page.screenshot(path='/tmp/wear-past.png',animations='disabled')
    assert page.locator('#worn-on').evaluate('(e)=>e.getBoundingClientRect().right <= e.closest("dialog").getBoundingClientRect().right')
    page.mouse.click(150,20)
    expect(page.locator('#past')).to_be_visible()
    page.locator('#edit-note').click()
    page.locator('#entry-text').fill('Draft')
    page.once('dialog',lambda d:d.dismiss())
    page.locator('#sheet-back').click()
    expect(page.locator('#entry-text')).to_have_value('Draft')
    page.once('dialog',lambda d:d.accept())
    page.locator('#sheet-back').click()
    page.locator('#past').click()
    page.locator('#quantity').fill('3')
    page.get_by_role('button',name='Add past wears',exact=True).click()
    expect(page.locator('.success')).to_have_text('Past wears added')
    page.locator('#close').click()
    expect(first.locator('.count')).to_contain_text('5 wears')
    first.locator('[data-light]').click()
    expect(first.locator('.count')).to_contain_text('1 light')
    expect(first.locator('.last')).to_have_text('Last worn today')
    first.get_by_text('Mark for wash').click()
    ready=page.locator('.card').last
    ready.get_by_text('Flag stain').click()
    ready.locator('.photo-button').click()
    page.locator('#edit-note').click()
    page.locator('#entry-text').fill('Small hole')
    page.get_by_text('Save',exact=True).click()
    page.locator('#edit-stain').click()
    page.locator('#entry-text').fill('Left sleeve')
    page.get_by_text('Save',exact=True).click()
    page.locator('#close').click()
    page.get_by_role('button',name='Wash a load',exact=True).click()
    expect(page.locator('.warning')).to_have_text('Left sleeve')
    expect(page.locator('[name=wash-item]').first).to_be_checked()
    expect(page.locator('[name=wash-item]').nth(1)).not_to_be_checked()
    page.get_by_role('button',name='Record wash',exact=True).click()
    expect(first.locator('.count')).to_contain_text('0 wears')
    expect(first.locator('.last')).to_have_text('Fresh')
    page.locator('#toast').get_by_role('button',name='Undo').click()
    expect(ready.locator('.count')).to_contain_text('5 wears')
    ready.locator('.photo-button').click()
    expect(page.locator('#edit-note')).to_contain_text('Small hole')
    expect(page.locator('#edit-stain')).to_contain_text('Left sleeve')
    page.keyboard.press('Escape')
    ready.get_by_text('Make available').click()
    expect(first.locator('.count')).to_contain_text('5 wears')
    context.set_offline(False); saved(page)

    # Failed writes recover on a timer, without an online/focus event or a sync button.
    failures=[]
    def transient(route):
        if not failures:
            failures.append(True)
            route.fulfill(status=503,content_type='application/json',body='{"error":"Temporarily unavailable"}')
        else:
            route.continue_()
    page.route('**/api/sync',transient)
    first.get_by_role('button',name='+1 Wear now',exact=True).click()
    expect(page.locator('#status')).to_contain_text('1 pending')
    saved(page)
    page.unroute('**/api/sync')
    expect(first.locator('.count')).to_contain_text('6 wears')

    page.route('**/api/sync',lambda route:route.fulfill(status=401,content_type='application/json',body='{"error":"Sign in to sync"}'))
    first.get_by_role('button',name='+1 Wear now',exact=True).click()
    expect(page.locator('#signin')).to_be_visible()
    expect(page.locator('#status')).to_contain_text('1 pending')
    page.unroute('**/api/sync')
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    saved(page); expect(page.locator('#signin')).to_be_hidden()

    # A second device receives photos and records; the first polls for its changes.
    other=browser.new_context()
    fresh=other.new_page();fresh.goto('http://localhost:8765');saved(fresh)
    expect(fresh.locator('.card').first.locator('.count')).to_contain_text('7 wears')
    assert fresh.locator('.card img').evaluate_all('images=>images.every(img=>img.complete&&img.naturalWidth>0)')
    fresh.locator('.card').first.get_by_role('button',name='+1 Wear now',exact=True).click();saved(fresh)
    expect(first.locator('.count')).to_contain_text('8 wears',timeout=35000)
    page.screenshot(path='/tmp/wearlog-mobile-v3.png',full_page=True)
    fresh.screenshot(path='/tmp/wearlog-desktop-v3.png',full_page=True)
    page.locator('#add').click()
    page.screenshot(path='/tmp/wearlog-add-v3.png',full_page=True)
    page.locator('#close').click()
    # Crop a gallery batch, reuse the group, skip a bad selection, and finish unnamed.
    context.set_offline(True)
    page.locator('#add').click()
    image_file={'name':'shirt.png','mimeType':'image/png','buffer':base64.b64decode(photo)}
    page.locator('#photo').set_input_files([image_file,image_file,image_file])
    expect(page.locator('#batch-position')).to_have_text('Photo 1 of 3')
    expect(page.locator('#crop')).to_be_visible()
    expect(page.locator('#name-label')).to_be_hidden()
    expect(page.locator('#group-select')).to_have_value('0')
    page.locator('#zoom').fill('1.5')
    page.locator('#dialog').get_by_role('button',name='Save & next',exact=True).click()
    expect(page.locator('#batch-position')).to_have_text('Photo 2 of 3')
    expect(page.locator('#batch-added')).to_have_text('1 added')
    expect(page.locator('#zoom')).to_have_value('1')
    expect(page.locator('.card')).to_have_count(3)
    page.locator('#skip-photo').click()
    expect(page.locator('#batch-position')).to_have_text('Photo 3 of 3')
    expect(page.locator('#crop')).to_be_visible()
    page.locator('#dialog').get_by_role('button',name='Save last',exact=True).click()
    expect(page.locator('#dialog')).not_to_be_visible()
    expect(page.locator('.card')).to_have_count(4)
    assert page.locator('.card h3').count()==1
    # An unreadable next photo cannot accidentally save the previous crop twice.
    page.locator('#add').click()
    bad={'name':'bad.png','mimeType':'image/png','buffer':b'not an image'}
    page.locator('#photo').set_input_files([image_file,bad,image_file])
    expect(page.locator('#crop')).to_be_visible()
    page.locator('#dialog').get_by_role('button',name='Save & next',exact=True).click()
    expect(page.locator('#form-error')).to_contain_text('Could not open')
    expect(page.locator('#dialog button[type=submit]')).to_be_disabled()
    page.locator('#skip-photo').click()
    expect(page.locator('#batch-position')).to_have_text('Photo 3 of 3')
    expect(page.locator('#crop')).to_be_visible()
    # Close midway: completed items survive reload; the unsaved crop is discarded.
    page.once('dialog',lambda d:d.accept())
    page.locator('#close').click()
    page.reload()
    expect(page.locator('.card')).to_have_count(5)
    context.set_offline(False);saved(page)
    page.evaluate('window.scrollTo(0,400)')
    assert abs(page.locator('.app-header').bounding_box()['y'])<1
    page.locator('#settings').click()
    expect(page.locator('#dialog-title')).to_have_text('Settings')
    page.screenshot(path='/tmp/wear-settings.png',animations='disabled')
    def pull_header(distance):
        head=page.locator('#dialog .dialog-head').bounding_box()
        page.mouse.move(140,head['y']+10)
        page.mouse.down()
        page.mouse.move(140,head['y']+10+distance,steps=8)
        page.mouse.up()
    pull_header(150)
    expect(page.locator('#dialog')).to_be_hidden()
    page.locator('#settings').tap()
    expect(page.locator('#dialog-title')).to_be_focused()
    expect(page.locator('#close')).not_to_be_focused()
    page.keyboard.press('Tab')
    expect(page.locator('#close')).to_be_focused()
    page.locator('#recycle').click()
    expect(page.locator('#dialog-title')).to_have_text('Deleted garments')
    pull_header(25)
    page.locator("#dialog").evaluate("d=>Promise.all(d.getAnimations().map(a=>a.finished))")
    expect(page.locator('#sheet-back')).to_be_visible()
    assert page.locator('#dialog').evaluate("d=>!d.style.translate")
    pull_header(130)
    expect(page.locator('#dialog')).to_be_hidden()
    page.evaluate('window.scrollTo(0,0)')
    page.locator('#add').click()
    page.locator('#photo').set_input_files([image_file,image_file])
    expect(page.locator('#crop')).to_be_visible()
    page.screenshot(path='/tmp/wearlog-batch-v4.png',full_page=True)
    page.once('dialog',lambda d:d.accept())
    page.locator('#close').click()
    page.screenshot(path='/tmp/wearlog-header-v4.png',full_page=True)
    original_history = page.evaluate('history.length')
    page.locator('.brand').click()
    assert page.evaluate('history.length') == original_history
    expect(page.locator('#create-wardrobe')).to_be_hidden()
    drawer=page.locator('#wardrobe-menu')
    def slide_drawer(start,end):
        return page.evaluate('''([start,end])=>{
          const menu=document.querySelector('#wardrobe-menu');
          const target=menu.open?menu:document.body;
          let position;
          for(const [type,x] of [['touchstart',start],['touchmove',end],['touchend',end]]){
            const touch=new Touch({identifier:1,target,clientX:x,clientY:120});
            target.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,
              touches:type==='touchend'?[]:[touch],changedTouches:[touch]}));
            if(type==='touchmove')position=menu.getBoundingClientRect().left;
          }
          return position;
        }''',[start,end])
    def settled_drawer():
        drawer.evaluate('d=>Promise.all(d.getAnimations().map(a=>a.finished))')
        expect(drawer).to_be_visible()
    assert slide_drawer(36,158)<0
    settled_drawer()
    assert slide_drawer(240,215)<0
    settled_drawer()
    assert slide_drawer(240,100)<0
    expect(drawer).to_be_hidden()
    for action in ['Escape','outside','close']:
        page.locator('#open-wardrobes').click()
        settled_drawer()
        if action=='Escape':page.keyboard.press('Escape')
        elif action=='outside':page.touchscreen.tap(378,180)
        else:page.locator('#close-wardrobes').click()
        expect(drawer).to_be_hidden()
    slide_drawer(36,158)
    settled_drawer()

    def wardrobe_action(selector):
        page.locator('#open-wardrobes').click()
        page.locator(selector).click()

    # Pending offline events stay in their original wardrobe after switching.
    page.locator('#create-wardrobe').click()
    page.locator('#wardrobe-name').fill('Home')
    page.get_by_role('button',name='Create wardrobe',exact=True).click()
    expect(page.locator('#wardrobe-title')).to_have_text('Home')
    home = page.locator('[aria-current=true][data-wardrobe]').get_attribute('data-wardrobe')
    expect(page.locator('.card')).to_have_count(0)
    wardrobe_action('[data-wardrobe="legacy"]')
    expect(page.locator('#wardrobe-title')).to_have_text('Martin’s Wardrobe')
    saved(page)
    context.set_offline(True)
    original_count = first.locator('.count').inner_text()
    first.get_by_role('button',name='+1 Wear now',exact=True).click()
    expect(page.locator('#status')).to_contain_text('1 pending')
    wardrobe_action(f'[data-wardrobe="{home}"]')
    expect(page.locator('#wardrobe-title')).to_have_text('Home')
    expect(page.locator('.card')).to_have_count(0)
    context.set_offline(False)
    saved(page)
    fresh.reload()
    expect(fresh.locator('.card').first.locator('.count')).not_to_have_text(original_count)
    wardrobe_action('[data-wardrobe="legacy"]')
    expect(page.locator('#wardrobe-title')).to_have_text('Martin’s Wardrobe')
    first.locator('.photo-button').click()
    expect(page.locator('.history').first).to_contain_text('Local')
    page.locator('.manage summary').click()
    page.locator('#delete-garment').click()
    page.get_by_role('button',name='Delete garment',exact=True).click()
    expect(page.locator('.card')).to_have_count(4)
    saved(page)
    page.locator('#settings').click()
    page.locator('#recycle').click()
    page.locator('[data-restore]').first.click()
    expect(page.locator('.card')).to_have_count(5)
    page.keyboard.press('Escape')
    expect(page.locator('#recycle')).to_be_visible()
    page.keyboard.press('Escape')
    saved(page)
    wardrobe_action(f'[data-wardrobe="{home}"]')
    expect(page.locator('#wardrobe-title')).to_have_text('Home')
    wardrobe_action(f'[data-manage-wardrobe="{home}"]')
    expect(page.locator('#dialog-content')).to_contain_text('local@example.com (you)')
    page.locator('#share-wardrobe').click()
    expect(page.locator('#invite-qr')).to_be_visible()
    page.wait_for_function("document.querySelector('#invite-qr').naturalWidth > 0")
    qr_image = page.locator('#invite-qr').get_attribute('src')
    expect(page.locator('#invite-code')).to_have_value(re.compile(r'^[a-z2-9]{8}$'))
    for field in ['#invite-link', '#invite-code']:
        assert page.locator(field).evaluate("element => getComputedStyle(element).fontSize") == '16px'
    page.locator('#copy-invite').click()
    expect(page.locator('#invite-link')).to_have_value(re.compile(r'/\?invite=[a-z2-9]{8}$'))
    invite_url = page.locator('#invite-link').input_value()
    recipient = browser.new_context()
    invited = recipient.new_page()
    profile = {'account':'test-recipient','name':'Recipient','wardrobes':[]}
    invited.route('**/api/wardrobes', lambda route: route.fulfill(json=profile))
    invited.route('**/api/invites?token=*', lambda route: route.fulfill(json={'id':home,'name':'Home','joined':False}))
    def accept_invite(route):
        profile['wardrobes'] = [{'id':home,'name':'Home'}]
        route.fulfill(json={'id':home,'name':'Home','joined':True})
    invited.route('**/api/invites', accept_invite)
    invited.route('**/api/sync', lambda route: route.fulfill(json={
        'version':3,'records':[],'acknowledged':[],'cursor':0,'hasMore':False
    }))
    invited.goto(invite_url)
    expect(invited.locator('#dialog-title')).to_have_text('Join Home?')
    invited.get_by_role('button',name='Join wardrobe',exact=True).click()
    expect(invited.locator('#wardrobe-title')).to_have_text('Home')
    assert '?invite=' not in invited.url
    profile['wardrobes'] = []
    invited.goto('http://localhost:8765')
    invited.locator('#open-wardrobes').click()
    invited.locator('#enter-invite').click()
    invited.locator('#invite-entry').fill(invite_url)
    invited.get_by_role('button',name='Continue',exact=True).click()
    expect(invited.locator('#dialog-title')).to_have_text('Join Home?')
    invited.get_by_role('button',name='Join wardrobe',exact=True).click()
    expect(invited.locator('#wardrobe-title')).to_have_text('Home')
    profile['wardrobes'] = []
    invited.goto('http://localhost:8765')
    invited.evaluate('''qr => {
      navigator.mediaDevices.getUserMedia = async () => {
        const image = new Image();
        image.src = qr;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 480;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 480, 480);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 40, 40, 400, 400);
        const stream = canvas.captureStream(15);
        window.inviteCameraTrack = stream.getVideoTracks()[0];
        const refresh = setInterval(() => {
          if (window.inviteCameraTrack.readyState === 'ended') clearInterval(refresh);
          else ctx.drawImage(image, 40, 40, 400, 400);
        }, 100);
        return stream;
      };
    }''', qr_image)
    invited.locator('#open-wardrobes').click()
    invited.locator('#enter-invite').click()
    expect(invited.locator('#invite-entry')).to_have_css('font-size', '16px')
    invited.locator('#scan-invite').click()
    expect(invited.locator('#dialog-title')).to_have_text('Join Home?', timeout=15000)
    assert invited.evaluate("window.inviteCameraTrack.readyState") == 'ended'
    invited.get_by_role('button',name='Join wardrobe',exact=True).click()
    expect(invited.locator('#wardrobe-title')).to_have_text('Home')
    recipient.close()
    page.locator('#leave-wardrobe').click()
    expect(page.locator('#dialog-content')).to_contain_text('permanently deletes')
    page.get_by_role('button',name='Leave and delete').click()
    expect(page.locator('#wardrobe-title')).to_have_text('Martin’s Wardrobe')
    wardrobe_action('[data-manage-wardrobe="legacy"]')
    page.locator('#leave-wardrobe').click()
    page.get_by_role('button',name='Leave and delete').click()
    expect(page.locator('#onboarding')).to_be_visible()
    page.locator('#first-wardrobe').click()
    expect(page.locator('#wardrobe-name')).to_have_value('Local’s Wardrobe')
    page.get_by_role('button',name='Create wardrobe',exact=True).click()
    expect(page.locator('#wardrobe-title')).to_have_text('Local’s Wardrobe')
    assert not errors,errors
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert context.request.post('http://localhost:8765/api/sync',data={'records':[]},headers={'Origin':'https://evil.example'}).status==403
    assert context.request.post('http://localhost:8765/api/sync',data='bad').status==426
    print('PASS: onboarding, invite confirmation, wardrobe switching and deletion, scoped offline sync, actor history, gallery batch save/skip, invalid-photo recovery, partial-batch persistence, clickable picker, sticky header;  cropped photo, pasted image, group picker, optional name, 16px inputs, offline reload, wash/undo, automatic retry, session recovery, cross-device polling and mobile layout')
    browser.close()
