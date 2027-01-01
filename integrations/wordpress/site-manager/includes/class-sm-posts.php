<?php
// News posts (WordPress posts): list, create once per source id, take down and bring back. Routes are registered by SM_Rest.
declare(strict_types=1);

if (!defined('ABSPATH')) {
    exit;
}

final class SM_Posts
{
    private const STATUSES = ['publish', 'draft', 'private'];

    private static function error(int $status, string $code, string $message): WP_Error
    {
        return new WP_Error($code, $message, ['status' => $status]);
    }

    /** Where visitors see the list of posts; null when the site has a static front page and no posts page. */
    public static function news_url(): ?string
    {
        if (get_option('show_on_front') !== 'page') {
            return (string) home_url('/');
        }
        $page = (int) get_option('page_for_posts');
        $url = $page > 0 ? get_permalink($page) : false;
        return is_string($url) && $url !== '' ? $url : null;
    }

    private static function written(int $id): array
    {
        return ['id' => $id, 'url' => (string) get_permalink($id), 'status' => (string) get_post_status($id)];
    }

    public static function index(WP_REST_Request $r): array
    {
        $posts = get_posts(['post_type' => 'post', 'post_status' => ['publish', 'future', 'draft', 'private'], 'posts_per_page' => 20, 'orderby' => 'date', 'order' => 'DESC']);
        $categories = get_terms(['taxonomy' => 'category', 'hide_empty' => false, 'number' => 50, 'orderby' => 'count', 'order' => 'DESC']);
        return [
            'posts' => array_map(static fn(WP_Post $p): array => [
                'id' => (int) $p->ID,
                'title' => (string) $p->post_title,
                'url' => (string) get_permalink($p),
                'status' => (string) $p->post_status,
                'date' => (string) $p->post_date,
                'excerpt' => mb_substr(SM_Pages::text_from_content((string) $p->post_excerpt), 0, 200),
            ], $posts),
            'categories' => array_map(static fn(WP_Term $t): array => ['id' => (int) $t->term_id, 'name' => html_entity_decode((string) $t->name, ENT_QUOTES, 'UTF-8'), 'count' => (int) $t->count], is_array($categories) ? $categories : []),
            'news_url' => self::news_url(),
        ];
    }

    private static function find(string $source_id): ?int
    {
        $ids = get_posts(['post_type' => 'post', 'post_status' => ['publish', 'future', 'draft', 'private', 'pending'], 'posts_per_page' => 1, 'fields' => 'ids', 'meta_key' => SM_Pages::SOURCE_META, 'meta_value' => $source_id]);
        return $ids ? (int) $ids[0] : null;
    }

    public static function create(WP_REST_Request $r): array|WP_Error
    {
        $b = $r->get_json_params();
        $b = is_array($b) ? $b : [];
        $source = sanitize_text_field((string) ($b['source_id'] ?? ''));
        $title = sanitize_text_field((string) ($b['title'] ?? ''));
        if ($source === '' || $title === '') {
            return self::error(400, 'sm_invalid', 'A post needs source_id and title.');
        }
        $existing = self::find($source);
        if ($existing !== null) {
            return self::written($existing);
        }
        $conn = SM_Auth::connection();
        $post = [
            'post_type' => 'post',
            'post_status' => ($b['status'] ?? '') === 'draft' ? 'draft' : 'publish',
            'post_title' => $title,
            'post_content' => wp_kses_post((string) ($b['content'] ?? '')),
            'post_excerpt' => sanitize_text_field((string) ($b['excerpt'] ?? '')),
            'comment_status' => 'closed', // a small business has nobody to clear comment spam
            'ping_status' => 'closed',
            'post_author' => $conn ? (int) $conn['user_id'] : 0,
            'meta_input' => [SM_Pages::SOURCE_META => $source], // saved with the post, so a repeated call always finds it
        ];
        $category = (int) ($b['category_id'] ?? 0);
        if ($category > 0 && term_exists($category, 'category')) {
            $post['post_category'] = [$category];
        }
        $photo = (int) ($b['featured_media'] ?? 0);
        if ($photo > 0) {
            $post['_thumbnail_id'] = $photo;
        }
        $id = wp_insert_post(wp_slash($post), true);
        if (is_wp_error($id)) {
            return self::error(500, 'sm_write_failed', $id->get_error_message());
        }
        return self::written((int) $id);
    }

    public static function set_status(WP_REST_Request $r): array|WP_Error
    {
        $id = (int) $r['id'];
        $b = $r->get_json_params();
        $status = (string) (is_array($b) ? ($b['status'] ?? '') : '');
        $p = get_post($id);
        if (!$p || $p->post_type !== 'post') {
            return self::error(404, 'sm_not_found', 'No such post.');
        }
        if ($status === 'trash') {
            if ($p->post_status !== 'trash' && !wp_trash_post($id)) {
                return self::error(500, 'sm_write_failed', 'The post could not be moved to the bin.');
            }
            return ['id' => $id, 'url' => '', 'status' => 'trash'];
        }
        if (!in_array($status, self::STATUSES, true)) {
            return self::error(400, 'sm_invalid', 'Unknown status.');
        }
        if ($p->post_status === 'trash') {
            wp_untrash_post($id);
        }
        $res = wp_update_post(['ID' => $id, 'post_status' => $status], true);
        return is_wp_error($res) ? self::error(500, 'sm_write_failed', $res->get_error_message()) : self::written($id);
    }
}
