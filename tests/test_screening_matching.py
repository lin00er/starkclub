"""必备/优先匹配与证据回溯共同分类；使用固定合成材料核对边界。"""
import unittest
from backend.services.resume_screening import requirement_items,verify_suggestion,assessment,model_material


class ScreeningMatchingTests(unittest.TestCase):
    def item(self,requirements='必备：提供摄影作品；优先：有剪辑经验',truncated=False):
        return {'requirements':requirements,'truncated':truncated,'warning':'',
                'segments':[{'source':'第2页','page':2,'method':'text','text':'我提供摄影作品集，参与过校园拍摄。尚不会剪辑。'}]}

    def check(self,requirement='必备：提供摄影作品',outcome='supported',quote='我提供摄影作品集',source='第2页'):
        return {'requirement':requirement,'outcome':outcome,'quote':quote,'source':source,'reason':'原文经验与要求的能力对应'}

    def test_requirement_prefixes_and_legacy_defaults(self):
        rows=requirement_items('摄影作品；优先：剪辑；【必备】构图\n[加分项] 排版；必须项：现场协作；优先：剪辑')
        self.assertEqual([row['kind'] for row in rows],['required','preferred','required','preferred','required'])
        self.assertEqual(rows[2]['text'],'构图')

    def test_required_matches_with_trace_qualify_despite_missing_or_conflicting_preferred(self):
        for checks in [[self.check()],[self.check(),self.check('优先：有剪辑经验','contradicted','尚不会剪辑')]]:
            status,evidence,note=verify_suggestion({'checks':checks},self.item())
            self.assertEqual(status,'qualified');self.assertEqual(evidence[0]['traceStatus'],'verified')
            self.assertEqual(evidence[0]['location']['page'],2);self.assertIn('优先项单列',note)
            counts=assessment(self.item()['requirements'],evidence)
            self.assertEqual(counts['required'],{'total':1,'matched':1,'partial':0,'contradicted':0,'unknown':0,'traceable':1})
            self.assertEqual(counts['preferred']['matched'],0)

    def test_required_partial_and_untraceable_claims_are_pending(self):
        for check,trace in [(self.check(outcome='partial'),'verified'),(self.check(quote='凭空编造的摄影奖项'),'invalid'),
                            (self.check(source='第99页'),'invalid'),(self.check(quote=''),'missing')]:
            status,evidence,_=verify_suggestion({'checks':[check]},self.item())
            self.assertEqual(status,'pending');self.assertEqual(evidence[0]['traceStatus'],trace)
        status,evidence,_=verify_suggestion({'checks':[self.check(quote='x'*1001)]},self.item())
        self.assertEqual(status,'pending');self.assertEqual(evidence[0]['quote'],'')

    def test_required_mismatch_needs_trace_and_preferred_only_never_qualifies(self):
        requirement='必备：有剪辑经验'
        item=self.item(requirement)
        self.assertEqual(verify_suggestion({'checks':[self.check(requirement,'contradicted','尚不会剪辑')]},item)[0],'unqualified')
        self.assertEqual(verify_suggestion({'checks':[self.check(requirement,'contradicted','未找到的原句')]},item)[0],'pending')
        self.assertEqual(verify_suggestion({'checks':[self.check('优先：提供摄影作品')]},self.item('优先：提供摄影作品'))[0],'pending')

    def test_missing_required_is_visible_and_truncation_blocks_both_terminal_suggestions(self):
        status,evidence,_=verify_suggestion({'checks':[self.check()]},self.item('必备：提供摄影作品；必备：构图'))
        self.assertEqual(status,'pending');self.assertEqual(len(evidence),2);self.assertEqual(evidence[1]['traceStatus'],'missing')
        self.assertEqual(verify_suggestion({'checks':[self.check()]},self.item(truncated=True))[0],'pending')
        requirement='必备：有剪辑经验'
        self.assertEqual(verify_suggestion({'checks':[self.check(requirement,'contradicted','尚不会剪辑')]},self.item(requirement,True))[0],'pending')

    def test_ocr_location_is_from_source_and_stale_counts_do_not_reuse_old_evidence(self):
        item=self.item();item['segments'][0]['method']='ocr';item['warning']='OCR须核对原件'
        check=self.check();check['location']={'page':999,'method':'text'}
        status,evidence,note=verify_suggestion({'checks':[check]},item)
        self.assertEqual(status,'qualified');self.assertEqual(evidence[0]['location']['page'],2)
        self.assertEqual(evidence[0]['location']['method'],'ocr');self.assertIn('OCR',note)
        counts=assessment(item['requirements'],evidence,True)
        self.assertEqual(counts['required']['matched'],0);self.assertEqual(counts['required']['traceable'],0)
        self.assertTrue(counts['stale'])

    def test_duplicate_checks_are_rejected_and_material_preserves_page_metadata(self):
        with self.assertRaises(ValueError):verify_suggestion({'checks':[self.check(),self.check()]},self.item())
        item={**self.item(),'applicationId':1,'name':'合成候选'}
        sent=model_material(item,1000)
        self.assertEqual(sent['segments'][0]['page'],2);self.assertEqual(sent['criteria'][1]['kind'],'preferred')
        item['warning']='仅提取PDF前8页'
        self.assertTrue(model_material(item,1000)['truncated'])
